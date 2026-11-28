import { createHash } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import * as s from "./schema";
import type { AnyDb } from "./recall-setup";
import { postClaimLines, PostingError } from "./claim-posting";
import { CorrectionError, recoupClaim, replacementOf, standingPosting } from "./claim-corrections";
import { planRemittance, type OurClaim } from "../lib/era";
import { addDays } from "../lib/dates";
import { parse835, type Remittance } from "../lib/x12-835";
import { build835, type BuildClaim } from "../lib/x12-835-build";

/*
 * ERAs (835 files) in the database: loading a file (each payment in it
 * becomes a remittance, never twice), working out what it posts against the
 * claims as they stand now, and posting the claims that are ready.
 */

type Practice = typeof s.practices.$inferSelect;

export class EraError extends Error {}

const hashOf = (r: Remittance) => createHash("sha256").update(r.text.replace(/\s+/g, "")).digest("hex");

/** Load an 835 file. Returns the new remittances, and the ones skipped because they were loaded before. */
export async function importEra(db: AnyDb, practiceId: number, fileName: string, text: string, userId: number | null) {
  const { remittances, warnings } = parse835(text);
  const added: number[] = [];
  const duplicates: number[] = [];
  for (const r of remittances) {
    const hash = hashOf(r);
    const [row] = await db
      .insert(s.remittances)
      .values({
        practiceId,
        fileName: fileName.slice(0, 200),
        hash,
        payerName: r.payerName,
        payerId: r.payerId,
        traceNumber: r.traceNumber,
        method: r.method || null,
        paymentCents: r.creditDebit === "D" ? -r.paymentCents : r.paymentCents,
        paymentDate: r.paymentDate,
        claimCount: r.claims.length,
        data: r,
        uploadedBy: userId,
      })
      .onConflictDoNothing()
      .returning({ id: s.remittances.id });
    if (row) added.push(row.id);
    else {
      const [old] = await db.select({ id: s.remittances.id }).from(s.remittances).where(and(eq(s.remittances.practiceId, practiceId), eq(s.remittances.hash, hash)));
      duplicates.push(old.id);
    }
  }
  return { added, duplicates, warnings };
}

export function listRemittances(db: AnyDb, practiceId: number, limit = 50) {
  return db
    .select({ r: { id: s.remittances.id, fileName: s.remittances.fileName, payerName: s.remittances.payerName, traceNumber: s.remittances.traceNumber, method: s.remittances.method, paymentCents: s.remittances.paymentCents, paymentDate: s.remittances.paymentDate, claimCount: s.remittances.claimCount, status: s.remittances.status, createdAt: s.remittances.createdAt }, by: s.users.name, posted: sql<number>`(select count(*)::int from claims c where c.remittance_id = "remittances"."id")` })
    .from(s.remittances)
    .leftJoin(s.users, eq(s.users.id, s.remittances.uploadedBy))
    .where(eq(s.remittances.practiceId, practiceId))
    .orderBy(desc(s.remittances.id))
    .limit(limit);
}

export async function getRemittance(db: AnyDb, practiceId: number, id: number) {
  const [r] = await db.select().from(s.remittances).where(and(eq(s.remittances.practiceId, practiceId), eq(s.remittances.id, id)));
  return r ?? null;
}

/** Our claims that a remittance names, in the shape the planner wants. */
async function ourClaims(db: AnyDb, practiceId: number, r: Remittance) {
  const ids = [...new Set(r.claims.map((c) => c.patientControl).filter((x) => /^\d+$/.test(x)).map(Number))].filter((n) => n <= 2147483647);
  const out = new Map<number, OurClaim>();
  if (!ids.length) return out;
  const [claims, lines] = await Promise.all([
    db
      .select({ c: s.claims, first: s.patients.firstName, last: s.patients.lastName, carrierName: s.carriers.name, carrierPayerId: s.carriers.payerId })
      .from(s.claims)
      .innerJoin(s.patients, eq(s.patients.id, s.claims.patientId))
      .innerJoin(s.carriers, eq(s.carriers.id, s.claims.carrierId))
      .where(and(eq(s.claims.practiceId, practiceId), inArray(s.claims.id, ids))),
    db.select().from(s.claimLines).where(inArray(s.claimLines.claimId, ids)),
  ]);
  for (const { c, first, last, carrierName, carrierPayerId } of claims) {
    const mine = lines.filter((l) => l.claimId === c.id).sort((a, b) => a.id - b.id);
    out.set(c.id, {
      id: c.id,
      kind: c.kind,
      status: c.status,
      ordinal: c.ordinal,
      remittanceId: c.remittanceId,
      patientName: `${first} ${last}`,
      carrierName,
      carrierPayerId,
      totalFeeCents: mine.reduce((a, l) => a + l.feeCents, 0),
      lines: mine.map((l) => ({ id: l.id, code: l.code, serviceDate: l.serviceDate, feeCents: l.feeCents, priorPaidCents: l.priorPaidCents })),
      ...(c.status === "replaced"
        ? { standingPaidCents: (await standingPosting(db, c.id)).paidCents, recoupedOn: c.recoupedOn, recoupRemittanceId: c.recoupRemittanceId, replacedBy: (await replacementOf(db, c.id))?.id ?? null }
        : {}),
    });
  }
  return out;
}

export async function planFor(db: AnyDb, practiceId: number, row: typeof s.remittances.$inferSelect) {
  return planRemittance(row.data, await ourClaims(db, practiceId, row.data), row.id);
}

/** The day ERA payments post: the payment date, but never in the future or on a closed day. */
export function postingDate(paymentDate: string | null, today: string, closedThrough: string | null) {
  let d = paymentDate && paymentDate < today ? paymentDate : today;
  if (closedThrough && d <= closedThrough) d = addDays(closedThrough, 1);
  return d;
}

const METHOD: Record<string, string> = { ACH: "eft", BOP: "eft", FWT: "eft", CHK: "check" };

/** Post the ready claims picked (by their place in the remittance). Each claim posts on its own; one that fails doesn't stop the rest. */
export async function postEra(db: AnyDb, practice: Practice, remittanceId: number, indexes: number[], userId: number | null, today: string) {
  const row = await getRemittance(db, practice.id, remittanceId);
  if (!row) throw new EraError("Remittance not found");
  const plan = await planFor(db, practice.id, row);
  const paidOn = postingDate(row.paymentDate, today, practice.closedThrough);
  if (paidOn > today) throw new EraError("Today is closed. Reopen it to post this ERA.");
  const want = new Set(indexes);
  const posted: { claimId: number; paidCents: number }[] = [];
  const failed: string[] = [];
  for (const c of plan.claims) {
    if (!want.has(c.index) || c.state !== "ready" || c.claimId == null) continue;
    try {
      if (c.action === "recoup") {
        const back = await recoupClaim(db, practice.id, userId, c.claimId, { postedOn: paidOn, remittanceId: row.id });
        posted.push({ claimId: c.claimId, paidCents: -back.paidCents });
        continue;
      }
      const r = await postClaimLines(db, practice.id, userId, c.claimId, {
        paidOn,
        reference: row.traceNumber,
        method: METHOD[row.method ?? ""] ?? "other",
        remittanceId: row.id,
        payerClaimNumber: c.remit.payerClaimNumber,
        lines: c.lines.map((l) => ({ lineId: l.lineId, paid: l.paidCents, writeoff: l.writeoffCents, deductible: l.deductibleCents, denialReason: l.denialReason })),
      });
      posted.push({ claimId: c.claimId, paidCents: r.paidCents });
    } catch (e) {
      if (!(e instanceof PostingError) && !(e instanceof CorrectionError)) throw e;
      failed.push(`Claim #${c.claimId}: ${e.message}`);
    }
  }
  // done once nothing is left to post automatically
  const after = await planFor(db, practice.id, row);
  if (!after.ready.length && !after.claims.some((c) => c.state === "attention")) await db.update(s.remittances).set({ status: "done" }).where(eq(s.remittances.id, row.id));
  return { posted, failed, paidOn };
}

/** Mark a remittance done by hand (what's left was posted another way). */
export async function closeRemittance(db: AnyDb, practiceId: number, id: number, done: boolean) {
  await db.update(s.remittances).set({ status: done ? "done" : "open" }).where(and(eq(s.remittances.practiceId, practiceId), eq(s.remittances.id, id)));
}

/**
 * Development only: write an 835 like the carrier would for some of the
 * outstanding claims (85% allowed, the estimate paid, the rest the patient's;
 * one line denied as not covered, plus a claim from another system), and load it.
 */
export async function makeTestEra(db: AnyDb, practice: Practice, today: string, userId: number | null) {
  const open = await db
    .select({ c: s.claims, carrier: s.carriers, first: s.patients.firstName, last: s.patients.lastName })
    .from(s.claims)
    .innerJoin(s.carriers, eq(s.carriers.id, s.claims.carrierId))
    .innerJoin(s.patients, eq(s.patients.id, s.claims.patientId))
    .where(and(eq(s.claims.practiceId, practice.id), eq(s.claims.kind, "claim"), inArray(s.claims.status, ["sent", "accepted"])))
    .orderBy(s.claims.id);
  if (!open.length) throw new EraError("No sent claims to pay — mark a claim as sent first");
  const byCarrier = new Map<number, typeof open>();
  for (const o of open) byCarrier.set(o.carrier.id, [...(byCarrier.get(o.carrier.id) ?? []), o]);
  const picked = [...byCarrier.values()].sort((a, b) => b.length - a.length)[0].slice(0, 4);
  const carrier = picked[0].carrier;
  const lines = await db.select().from(s.claimLines).where(inArray(s.claimLines.claimId, picked.map((p) => p.c.id)));
  const claims: BuildClaim[] = picked.map((p, ci) => {
    const mine = lines.filter((l) => l.claimId === p.c.id).sort((a, b) => a.id - b.id);
    return {
      patientControl: String(p.c.id),
      status: p.c.ordinal === 2 ? "2" : "1",
      payerClaimNumber: `${carrier.payerId ?? "PAYER"}${today.replace(/-/g, "")}${String(p.c.id).padStart(5, "0")}`,
      patient: { firstName: p.first, lastName: p.last },
      lines: mine.map((l, li) => {
        const deny = ci === picked.length - 1 && li === mine.length - 1 && mine.length > 1;
        const prior = l.priorPaidCents ?? 0;
        const allowed = Math.round((l.feeCents * 85) / 100);
        const writeoff = l.feeCents - allowed;
        const paid = deny ? 0 : Math.max(0, Math.min(l.expectedCents, allowed - prior));
        const patient = Math.max(0, allowed - prior - paid);
        const adjustments = [
          ...(writeoff > 0 ? [{ group: "CO", reason: "45", cents: writeoff }] : []),
          ...(prior > 0 ? [{ group: "OA", reason: "23", cents: prior }] : []),
          ...(patient > 0 ? [{ group: "PR", reason: deny ? "96" : "2", cents: patient }] : []),
        ];
        return { lineId: l.id, code: l.code, chargeCents: l.feeCents, paidCents: paid, serviceDate: l.serviceDate ?? today, adjustments, allowedCents: allowed, remarks: deny ? ["N130"] : [] };
      }),
    };
  });
  claims.push({ patientControl: "A99812", status: "1", payerClaimNumber: "X0099812", patient: { firstName: "Jordan", lastName: "Unknown" }, lines: [{ code: "D1110", chargeCents: 11500, paidCents: 9200, serviceDate: today, adjustments: [{ group: "CO", reason: "45", cents: 2300 }], allowedCents: 11500, remarks: [] }] });
  const text = build835({
    payerName: carrier.name,
    payerId: carrier.payerId ?? "TESTPAYER",
    payeeName: practice.billingName || practice.name,
    payeeNpi: practice.npi ?? "1234567893",
    traceNumber: `TEST${Date.now().toString().slice(-8)}`,
    paymentDate: today,
    method: "ACH",
    controlNumber: Math.floor(Date.now() / 1000) % 1000000000,
    claims,
  });
  const r = await importEra(db, practice.id, `test-era-${today}.835`, text, userId);
  return r.added[0];
}
