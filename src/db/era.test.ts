import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { describe, expect, it } from "vitest";
import * as schema from "./schema";
import { importEra, makeTestEra, planFor, postEra, postingDate } from "./era";
import { build835 } from "../lib/x12-835-build";

const s = schema;
const TODAY = "2026-11-23";

async function setup() {
  const db = drizzle(new PGlite(), { schema });
  await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  const [practice] = await db.insert(s.practices).values({ name: "Smile Dental", npi: "1234567893" }).returning();
  const P = practice.id;
  const [carrier] = await db.insert(s.carriers).values({ practiceId: P, name: "Delta Dental", payerId: "DDNC1" }).returning();
  const [plan] = await db.insert(s.insurancePlans).values({ practiceId: P, carrierId: carrier.id }).returning();
  const [ann] = await db.insert(s.patients).values({ practiceId: P, chartNo: "1", firstName: "Ann", lastName: "Lee" }).returning();
  await db.update(s.patients).set({ guarantorId: ann.id }).where(eq(s.patients.id, ann.id));
  const [exam, pro] = await db
    .insert(s.procedureCodes)
    .values([
      { practiceId: P, code: "D0120", description: "Periodic exam", abbr: "Exam", category: "diagnostic" },
      { practiceId: P, code: "D1110", description: "Prophylaxis - adult", abbr: "Pro", category: "preventive" },
    ])
    .returning();
  const entries = await db
    .insert(s.chartEntries)
    .values([
      { practiceId: P, patientId: ann.id, procedureCodeId: exam.id, status: "completed", feeCents: 6000, completedOn: "2026-11-02" },
      { practiceId: P, patientId: ann.id, procedureCodeId: pro.id, status: "completed", feeCents: 12000, completedOn: "2026-11-02" },
    ])
    .returning();
  await db.insert(s.ledgerEntries).values(entries.map((e) => ({ practiceId: P, patientId: ann.id, guarantorId: ann.id, kind: "charge" as const, amountCents: e.feeCents!, postedOn: "2026-11-02", description: "visit", chartEntryId: e.id })));
  const [claim] = await db.insert(s.claims).values({ practiceId: P, patientId: ann.id, planId: plan.id, carrierId: carrier.id, status: "sent" }).returning();
  const lines = await db
    .insert(s.claimLines)
    .values([
      { claimId: claim.id, chartEntryId: entries[0].id, procedureCodeId: exam.id, code: "D0120", description: "Periodic exam", serviceDate: "2026-11-02", feeCents: 6000, expectedCents: 4800 },
      { claimId: claim.id, chartEntryId: entries[1].id, procedureCodeId: pro.id, code: "D1110", description: "Prophylaxis", serviceDate: "2026-11-02", feeCents: 12000, expectedCents: 9600 },
    ])
    .returning();
  const era = (trace = "EFT1") =>
    build835({
      payerName: "Delta Dental",
      payerId: "DDNC1",
      payeeName: "Smile Dental",
      payeeNpi: "1234567893",
      traceNumber: trace,
      paymentDate: "2026-11-20",
      method: "ACH",
      controlNumber: 1,
      claims: [
        {
          patientControl: String(claim.id),
          status: "1",
          payerClaimNumber: "DD555",
          patient: { firstName: "Ann", lastName: "Lee" },
          lines: [
            { lineId: lines[0].id, code: "D0120", chargeCents: 6000, paidCents: 4000, serviceDate: "2026-11-02", adjustments: [{ group: "CO", reason: "45", cents: 1000 }, { group: "PR", reason: "2", cents: 1000 }] },
            { lineId: lines[1].id, code: "D1110", chargeCents: 12000, paidCents: 7000, serviceDate: "2026-11-02", adjustments: [{ group: "CO", reason: "45", cents: 2000 }, { group: "PR", reason: "1", cents: 3000 }] },
          ],
        },
      ],
    });
  return { db, practice, P, claim, lines, ann, era };
}

describe("ERA import and posting", () => {
  it("loads a remittance once, plans it, and posts the claim with payment, write-off and the payer's claim number", async () => {
    const { db, practice, P, claim, ann, era } = await setup();
    const first = await importEra(db, P, "delta.835", era(), null);
    expect(first.added).toHaveLength(1);
    expect((await importEra(db, P, "delta-again.835", era(), null)).duplicates).toEqual(first.added);

    const [row] = await db.select().from(s.remittances).where(eq(s.remittances.id, first.added[0]));
    expect(row).toMatchObject({ payerName: "DELTA DENTAL", traceNumber: "EFT1", method: "ACH", paymentCents: 11000, paymentDate: "2026-11-20", claimCount: 1, status: "open" });
    const plan = await planFor(db, P, row);
    expect(plan.balances).toBe(true);
    expect(plan.claims[0]).toMatchObject({ state: "ready", claimId: claim.id, paidCents: 11000, writeoffCents: 3000 });

    const r = await postEra(db, practice, row.id, [0], null, TODAY);
    expect(r).toMatchObject({ posted: [{ claimId: claim.id, paidCents: 11000 }], failed: [], paidOn: "2026-11-20" });
    const [c] = await db.select().from(s.claims).where(eq(s.claims.id, claim.id));
    expect(c).toMatchObject({ status: "paid", remittanceId: row.id, payerClaimNumber: "DD555", paymentReference: "EFT1" });
    const lines = await db.select().from(s.claimLines).where(eq(s.claimLines.claimId, claim.id)).orderBy(s.claimLines.id);
    expect(lines.map((l) => [l.paidCents, l.writeoffCents, l.deductibleCents])).toEqual([[4000, 1000, 0], [7000, 2000, 3000]]);
    const [pay] = await db.select().from(s.payments).where(eq(s.payments.claimId, claim.id));
    expect(pay).toMatchObject({ source: "insurance", method: "eft", amountCents: 11000, remittanceId: row.id });
    const ledger = await db.select().from(s.ledgerEntries).where(eq(s.ledgerEntries.guarantorId, ann.id));
    expect(ledger.reduce((a, e) => a + e.amountCents, 0)).toBe(18000 - 11000 - 3000); // patient owes the $40
    const [done] = await db.select().from(s.remittances).where(eq(s.remittances.id, row.id));
    expect(done.status).toBe("done");

    // posting again does nothing
    expect((await postEra(db, practice, row.id, [0], null, TODAY)).posted).toEqual([]);
    expect((await planFor(db, P, done)).claims[0].state).toBe("posted_here");
    // another ERA for the same claim sees it already paid
    const other = await importEra(db, P, "second.835", era("EFT2"), null);
    const [row2] = await db.select().from(s.remittances).where(eq(s.remittances.id, other.added[0]));
    expect((await planFor(db, P, row2)).claims[0].state).toBe("posted_before");
  });

  it("posts on the first open day when the payment date is closed", async () => {
    expect(postingDate("2026-11-20", TODAY, "2026-11-21")).toBe("2026-11-22");
    expect(postingDate("2026-11-30", TODAY, null)).toBe(TODAY);
  });

  it("makes a test ERA from sent claims (development)", async () => {
    const { db, practice, claim } = await setup();
    const id = await makeTestEra(db, practice, TODAY, null);
    const [row] = await db.select().from(s.remittances).where(eq(s.remittances.id, id));
    const plan = await planFor(db, practice.id, row);
    expect(plan.claims.map((c) => [c.claimId, c.state])).toEqual([[claim.id, "ready"], [null, "attention"]]);
    expect(plan.claims[0].lines[1]).toMatchObject({ paidCents: 0, denialReason: expect.stringMatching(/PR-96: not covered/) });
  });
});
