import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { describe, expect, it } from "vitest";
import * as schema from "./schema";
import { addableEntryIds, markReplaced, recoupClaim, replacementOf, standingPosting, startCorrection } from "./claim-corrections";
import { postClaimLines } from "./claim-posting";
import { importEra, planFor, postEra } from "./era";
import { build835 } from "../lib/x12-835-build";
import { checkClaim } from "../lib/claim-check";
import { checkLocation, correctionOptions } from "../lib/claim-correction";
import { generate837D } from "../lib/x12-837d";
import type { ClaimData } from "../lib/claim-data";

const s = schema;
const TODAY = "2026-11-24";

async function setup() {
  const db = drizzle(new PGlite(), { schema });
  await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  const [practice] = await db.insert(s.practices).values({ name: "Smile Dental", npi: "1234567893" }).returning();
  const P = practice.id;
  const [carrier] = await db.insert(s.carriers).values({ practiceId: P, name: "Delta Dental", payerId: "DDNC1" }).returning();
  const [plan] = await db.insert(s.insurancePlans).values({ practiceId: P, carrierId: carrier.id }).returning();
  const [ann] = await db.insert(s.patients).values({ practiceId: P, chartNo: "1", firstName: "Ann", lastName: "Lee" }).returning();
  await db.update(s.patients).set({ guarantorId: ann.id }).where(eq(s.patients.id, ann.id));
  const [fill, pro, sealant] = await db
    .insert(s.procedureCodes)
    .values([
      { practiceId: P, code: "D2392", description: "Resin, two surfaces, posterior", abbr: "C2", category: "restorative", treatmentArea: "surface" },
      { practiceId: P, code: "D1110", description: "Prophylaxis - adult", abbr: "Pro", category: "preventive" },
      { practiceId: P, code: "D1351", description: "Sealant", abbr: "Seal", category: "preventive", treatmentArea: "tooth" },
    ])
    .returning();
  const entries = await db
    .insert(s.chartEntries)
    .values([
      { practiceId: P, patientId: ann.id, procedureCodeId: fill.id, status: "completed", tooth: "15", surfaces: "MO", feeCents: 20000, completedOn: "2026-11-02" },
      { practiceId: P, patientId: ann.id, procedureCodeId: pro.id, status: "completed", feeCents: 10000, completedOn: "2026-11-02" },
      { practiceId: P, patientId: ann.id, procedureCodeId: sealant.id, status: "completed", tooth: "3", feeCents: 5000, completedOn: "2026-11-02" },
    ])
    .returning();
  await db.insert(s.ledgerEntries).values(entries.map((e) => ({ practiceId: P, patientId: ann.id, guarantorId: ann.id, kind: "charge" as const, amountCents: e.feeCents!, postedOn: "2026-11-02", description: "visit", chartEntryId: e.id })));
  const [claim] = await db.insert(s.claims).values({ practiceId: P, patientId: ann.id, planId: plan.id, carrierId: carrier.id, status: "sent", sendMethod: "electronic", sentAt: new Date("2026-11-03T15:00:00Z") }).returning();
  const lines = await db
    .insert(s.claimLines)
    .values([
      { claimId: claim.id, chartEntryId: entries[0].id, procedureCodeId: fill.id, code: "D2392", description: "Resin", tooth: "15", surfaces: "MO", serviceDate: "2026-11-02", feeCents: 20000, expectedCents: 12000 },
      { claimId: claim.id, chartEntryId: entries[1].id, procedureCodeId: pro.id, code: "D1110", description: "Prophylaxis", serviceDate: "2026-11-02", feeCents: 10000, expectedCents: 8000 },
    ])
    .returning();
  const balance = async () => (await db.select().from(s.ledgerEntries).where(eq(s.ledgerEntries.guarantorId, ann.id))).reduce((a, e) => a + e.amountCents, 0);
  const pay = (claimId: number, rows: { lineId: number; paid: number; writeoff: number }[], payerClaimNumber: string | null = null) =>
    postClaimLines(db, P, null, claimId, { paidOn: "2026-11-15", reference: "EFT1", method: "eft", payerClaimNumber, lines: rows.map((r) => ({ ...r, deductible: 0, denialReason: null })) });
  return { db, practice, P, carrier, ann, claim, lines, entries, balance, pay };
}

describe("corrected claims", () => {
  it("copies a paid claim into a draft that replaces it, and marks the original replaced when sent", async () => {
    const { db, P, claim, lines, pay } = await setup();
    await pay(claim.id, [{ lineId: lines[0].id, paid: 12000, writeoff: 3000 }, { lineId: lines[1].id, paid: 8000, writeoff: 1000 }], "DD777");

    const id = await startCorrection(db, P, claim.id);
    const [n] = await db.select().from(s.claims).where(eq(s.claims.id, id));
    expect(n).toMatchObject({ status: "draft", replacesClaimId: claim.id, replacesPayerClaimNumber: "DD777", ordinal: 1, carrierId: claim.carrierId });
    const copied = await db.select().from(s.claimLines).where(eq(s.claimLines.claimId, id)).orderBy(s.claimLines.id);
    expect(copied.map((l) => [l.code, l.tooth, l.surfaces, l.expectedCents, l.paidCents])).toEqual([["D2392", "15", "MO", 12000, null], ["D1110", null, null, 8000, null]]);
    expect(await replacementOf(db, claim.id)).toEqual({ id, status: "draft" });
    await expect(startCorrection(db, P, claim.id)).rejects.toThrow(`Corrected claim #${id} already exists`);
    await expect(startCorrection(db, P, id)).rejects.toThrow("hasn't been sent");

    await db.transaction((tx) => markReplaced(tx, P, n));
    const [orig] = await db.select().from(s.claims).where(eq(s.claims.id, claim.id));
    expect(orig.status).toBe("replaced");
    // replaced again: nothing to replace
    await expect(db.transaction((tx) => markReplaced(tx, P, n))).rejects.toThrow("is replaced now");
  });

  it("won't correct a claim a secondary was billed from", async () => {
    const { db, P, claim, lines, pay } = await setup();
    await pay(claim.id, [{ lineId: lines[0].id, paid: 12000, writeoff: 0 }, { lineId: lines[1].id, paid: 8000, writeoff: 0 }]);
    const [sec] = await db.insert(s.claims).values({ practiceId: P, patientId: claim.patientId, planId: claim.planId, carrierId: claim.carrierId, ordinal: 2, primaryClaimId: claim.id }).returning();
    await expect(startCorrection(db, P, claim.id)).rejects.toThrow(`Secondary claim #${sec.id}`);
  });

  it("offers a correction's lines and the patient's unbilled work, and frees lines left off once the original is replaced", async () => {
    const { db, P, claim, entries } = await setup();
    const id = await startCorrection(db, P, claim.id);
    const [n] = await db.select().from(s.claims).where(eq(s.claims.id, id));
    // the sealant was never billed
    expect(await addableEntryIds(db, P, n)).toEqual([entries[2].id]);
    // take the prophy off the correction: it's still on the original, so it can come back
    const [prophy] = await db.select().from(s.claimLines).where(eq(s.claimLines.claimId, id)).orderBy(s.claimLines.id).offset(1);
    await db.delete(s.claimLines).where(eq(s.claimLines.id, prophy.id));
    expect((await addableEntryIds(db, P, n)).sort()).toEqual([entries[1].id, entries[2].id].sort());
  });

  it("takes back the original's payment and write-off, once", async () => {
    const { db, P, claim, lines, pay, balance } = await setup();
    await pay(claim.id, [{ lineId: lines[0].id, paid: 12000, writeoff: 3000 }, { lineId: lines[1].id, paid: 8000, writeoff: 1000 }], "DD777");
    expect(await balance()).toBe(35000 - 20000 - 4000);
    await expect(recoupClaim(db, P, null, claim.id, { postedOn: TODAY })).rejects.toThrow("Only a claim that a corrected claim replaced");

    const id = await startCorrection(db, P, claim.id);
    const [n] = await db.select().from(s.claims).where(eq(s.claims.id, id));
    await db.transaction((tx) => markReplaced(tx, P, n));
    expect(await standingPosting(db, claim.id)).toMatchObject({ paidCents: 20000, writeoffCents: 4000 });

    expect(await recoupClaim(db, P, null, claim.id, { postedOn: TODAY })).toEqual({ paidCents: 20000, writeoffCents: 4000 });
    expect(await balance()).toBe(35000);
    expect(await standingPosting(db, claim.id)).toMatchObject({ paidCents: 0, writeoffCents: 0 });
    const [orig] = await db.select().from(s.claims).where(eq(s.claims.id, claim.id));
    expect(orig).toMatchObject({ status: "replaced", recoupedOn: TODAY });
    // the deposit it came in is untouched
    const [p] = await db.select().from(s.payments).where(eq(s.payments.claimId, claim.id));
    expect(p.voidedAt).toBeNull();
    await expect(recoupClaim(db, P, null, claim.id, { postedOn: TODAY })).rejects.toThrow("already taken back");

    // the correction (tooth 14, not 15) is paid in full
    await db.update(s.claims).set({ status: "sent" }).where(eq(s.claims.id, id));
    const cl = await db.select().from(s.claimLines).where(eq(s.claimLines.claimId, id)).orderBy(s.claimLines.id);
    await pay(id, [{ lineId: cl[0].id, paid: 13000, writeoff: 3000 }, { lineId: cl[1].id, paid: 8000, writeoff: 1000 }]);
    expect(await balance()).toBe(35000 - 21000 - 4000);
  });

  it("ERA: the payer reverses the replaced claim and pays the correction in one remittance", async () => {
    const { db, practice, P, claim, lines, pay, balance } = await setup();
    await pay(claim.id, [{ lineId: lines[0].id, paid: 12000, writeoff: 3000 }, { lineId: lines[1].id, paid: 8000, writeoff: 1000 }], "DD777");
    const id = await startCorrection(db, P, claim.id);
    const [n] = await db.select().from(s.claims).where(eq(s.claims.id, id));
    await db.transaction(async (tx) => {
      await tx.update(s.claims).set({ status: "sent", sentAt: new Date() }).where(eq(s.claims.id, id));
      await markReplaced(tx, P, n);
    });
    const cl = await db.select().from(s.claimLines).where(eq(s.claimLines.claimId, id)).orderBy(s.claimLines.id);
    const era = (taken: number) =>
      build835({
        payerName: "Delta Dental",
        payerId: "DDNC1",
        payeeName: "Smile Dental",
        payeeNpi: "1234567893",
        traceNumber: `EFT${taken}`,
        paymentDate: "2026-11-22",
        method: "ACH",
        controlNumber: 2,
        claims: [
          {
            patientControl: String(claim.id),
            status: "22",
            payerClaimNumber: "DD777",
            patient: { firstName: "Ann", lastName: "Lee" },
            lines: [
              { lineId: lines[0].id, code: "D2392", chargeCents: -20000, paidCents: -taken, serviceDate: "2026-11-02", adjustments: [{ group: "CO", reason: "45", cents: -3000 }] },
              { lineId: lines[1].id, code: "D1110", chargeCents: -10000, paidCents: -8000, serviceDate: "2026-11-02", adjustments: [{ group: "CO", reason: "45", cents: -1000 }] },
            ],
          },
          {
            patientControl: String(id),
            status: "1",
            payerClaimNumber: "DD778",
            patient: { firstName: "Ann", lastName: "Lee" },
            lines: [
              { lineId: cl[0].id, code: "D2392", chargeCents: 20000, paidCents: 13000, serviceDate: "2026-11-02", adjustments: [{ group: "CO", reason: "45", cents: 3000 }, { group: "PR", reason: "2", cents: 4000 }] },
              { lineId: cl[1].id, code: "D1110", chargeCents: 10000, paidCents: 8000, serviceDate: "2026-11-02", adjustments: [{ group: "CO", reason: "45", cents: 1000 }, { group: "PR", reason: "2", cents: 1000 }] },
            ],
          },
        ],
      });

    // amounts that don't match what was posted: held for a person
    const wrong = await importEra(db, P, "wrong.835", era(11000), null);
    const [wrongRow] = await db.select().from(s.remittances).where(eq(s.remittances.id, wrong.added[0]));
    const wrongPlan = await planFor(db, P, wrongRow);
    expect(wrongPlan.claims[0]).toMatchObject({ action: "recoup", state: "attention", problem: expect.stringMatching(/taking back \$190\.00.*\$200\.00 was posted/) });

    const ok = await importEra(db, P, "delta.835", era(12000), null);
    const [row] = await db.select().from(s.remittances).where(eq(s.remittances.id, ok.added[0]));
    expect(row.paymentCents).toBe(21000 - 20000);
    const plan = await planFor(db, P, row);
    expect(plan.balances).toBe(true);
    expect(plan.claims.map((c) => [c.claimId, c.action, c.state])).toEqual([[claim.id, "recoup", "ready"], [id, "post", "ready"]]);
    expect(plan.claims[0].warnings[0]).toMatch(new RegExp(`Takes back the \\$200\\.00 paid on claim #${claim.id} \\(replaced by corrected claim #${id}\\)`));

    const r = await postEra(db, practice, row.id, [0, 1], null, TODAY);
    expect(r.failed).toEqual([]);
    expect(r.posted).toEqual([{ claimId: claim.id, paidCents: -20000 }, { claimId: id, paidCents: 21000 }]);
    expect(await balance()).toBe(35000 - 21000 - 4000);
    const [orig] = await db.select().from(s.claims).where(eq(s.claims.id, claim.id));
    expect(orig).toMatchObject({ status: "replaced", recoupedOn: "2026-11-22", recoupRemittanceId: row.id });
    const [done] = await db.select().from(s.remittances).where(eq(s.remittances.id, row.id));
    expect(done.status).toBe("done");
    expect((await planFor(db, P, done)).claims.map((c) => c.state)).toEqual(["posted_here", "posted_here"]);
    // the earlier, mismatched file now sees the take-back already done
    expect((await planFor(db, P, wrongRow)).claims[0].state).toBe("posted_before");
  });
});

describe("corrected claim files and checks", () => {
  const base: ClaimData = {
    id: 42,
    kind: "claim",
    ordinal: 1,
    practice: { name: "Smile", billingName: "Smile Dental PC", taxId: "123456789", npi: "1234567893", address1: "1 Main", city: "Raleigh", state: "NC", zip: "27601", phone: null, submitterId: "SUB1" },
    provider: { firstName: "Ana", lastName: "Diaz", npi: "1234567893" },
    payer: { name: "Delta", payerId: "DDNC1", address: null },
    groupNumber: "G1",
    employer: null,
    memberId: "M1",
    relationship: "self",
    subscriber: { firstName: "Ann", lastName: "Lee", birthDate: "1980-01-01", sex: "F", address1: "2 Oak", city: "Raleigh", state: "NC", zip: "27601" },
    patient: { firstName: "Ann", lastName: "Lee", birthDate: "1980-01-01", sex: "F", address1: "2 Oak", city: "Raleigh", state: "NC", zip: "27601", chartNo: "1" },
    otherCoverage: null,
    lines: [{ lineNo: 1, lineId: 7, code: "D2392", description: "Resin", treatmentArea: "surface", tooth: "14", surfaces: "MO", area: null, serviceDate: "2026-11-02", feeCents: 20000, priorPaidCents: null }],
  };
  const file = (c: ClaimData) => generate837D([c], { controlNumber: 1, receiverId: "CH", receiverName: "CH", production: false, now: new Date("2026-11-24T12:00:00Z") });

  it("writes frequency 7 with the original's payer claim number, and remarks", () => {
    const x = file({ ...base, frequency: "7", originalPayerClaimNumber: "DD777", remarks: "Corrected tooth: #14, not #15" });
    expect(x).toMatch(/CLM\*42\*200\*\*\*11:B:7\*/);
    expect(x).toMatch(/\*Y\*Y~\s*REF\*F8\*DD777~\s*NTE\*ADD\*CORRECTED TOOTH #14, NOT #15~/); // ":" is the component separator, so it's dropped
    expect(file(base)).toMatch(/11:B:1\*/);
    expect(file(base)).not.toMatch(/REF\*F8/);
    expect(file({ ...base, frequency: "8", originalPayerClaimNumber: "DD777" })).toMatch(/11:B:8\*[\s\S]*REF\*F8\*DD777~/);
  });

  it("needs the original's payer claim number to send a correction electronically", () => {
    const issues = checkClaim({ ...base, frequency: "7", originalPayerClaimNumber: null }, { electronic: true });
    expect(issues).toContainEqual(expect.objectContaining({ level: "error", where: "Correction" }));
    expect(checkClaim({ ...base, frequency: "7", originalPayerClaimNumber: null }, { electronic: false })).toContainEqual(expect.objectContaining({ level: "warning", where: "Correction" }));
    expect(checkClaim({ ...base, frequency: "7", originalPayerClaimNumber: "DD777" }, { electronic: true }).filter((i) => i.level === "error")).toEqual([]);
    expect(checkClaim({ ...base, frequency: "8", originalPayerClaimNumber: null }, { electronic: true })).toContainEqual(expect.objectContaining({ level: "error", where: "Cancellation" }));
  });

  it("checks a corrected location against how the code is charted", () => {
    expect(checkLocation("D2392", "surface", { tooth: "14", surfaces: "om" })).toEqual({ tooth: "14", surfaces: "MO", area: null });
    expect(() => checkLocation("D2392", "surface", { tooth: "14", surfaces: "" })).toThrow("at least one surface");
    expect(() => checkLocation("D2392", "surface", { tooth: "14", surfaces: "MX" })).toThrow("M, O, D, B, L, F, I");
    expect(() => checkLocation("D1351", "tooth", { tooth: "33" })).toThrow("tooth number");
    expect(checkLocation("D4341", "quadrant", { area: "ul" })).toEqual({ tooth: null, surfaces: null, area: "UL" });
    expect(() => checkLocation("D5110", "arch", { area: "UR" })).toThrow("arch");
    expect(checkLocation("D1110", "mouth", { tooth: "3" })).toEqual({ tooth: null, surfaces: null, area: null });
  });

  it("says what a claim can do next", () => {
    const o = (status: string, extra: Partial<Parameters<typeof correctionOptions>[0]> = {}) => correctionOptions({ kind: "claim", status, sendMethod: "electronic", payerClaimNumber: null, sentAt: new Date(), ...extra });
    expect(o("sent")).toMatchObject({ correct: true, rejected: true, resend: true, cancellation: false });
    expect(o("accepted")).toMatchObject({ correct: true, rejected: false, resend: true });
    expect(o("paid")).toMatchObject({ correct: true, rejected: false, resend: false });
    expect(o("draft")).toMatchObject({ correct: false, rejected: false, resend: false });
    expect(o("void")).toMatchObject({ cancellation: true, cancellationReady: false });
    expect(o("void", { payerClaimNumber: "DD1" })).toMatchObject({ cancellation: true, cancellationReady: true });
    expect(o("void", { sendMethod: "paper" }).cancellation).toBe(false);
    expect(correctionOptions({ kind: "predetermination", status: "sent", sendMethod: "paper", payerClaimNumber: null, sentAt: null }).correct).toBe(false);
  });
});
