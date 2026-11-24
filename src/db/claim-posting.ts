import { and, eq, inArray } from "drizzle-orm";
import * as s from "./schema";
import type { AnyDb } from "./recall-setup";
import { money } from "../lib/money";

/*
 * Posting an insurance payment on a claim — the one place it happens, for an
 * EOB keyed in by hand and for an ERA (835). Per line: paid / write-off /
 * deductible / denial. Ledger: one insurance payment (−paid, with a payment
 * row so it can be deposited) and one write-off adjustment (−write-off), both
 * linked to the claim. Primary claims also replace each procedure's estimate
 * with what was actually paid, so "benefits used this year" becomes real.
 */

export class PostingError extends Error {}

export type PostLine = { lineId: number; paid: number; writeoff: number; deductible: number; denialReason: string | null };

export async function postClaimLines(
  db: AnyDb,
  practiceId: number,
  userId: number | null,
  claimId: number,
  input: { paidOn: string; reference: string | null; method: string; lines: PostLine[]; remittanceId?: number | null; payerClaimNumber?: string | null },
) {
  const [c] = await db.select().from(s.claims).where(and(eq(s.claims.practiceId, practiceId), eq(s.claims.id, claimId)));
  if (!c) throw new PostingError("Claim not found");
  if (c.kind !== "claim") throw new PostingError("Use 'Record result' for pre-authorizations");
  if (!["sent", "accepted"].includes(c.status)) throw new PostingError(c.status === "draft" ? "Mark the claim as sent first" : `Claim is ${c.status}`);

  const dbLines = await db.select().from(s.claimLines).where(eq(s.claimLines.claimId, c.id));
  const byId = new Map(dbLines.map((l) => [l.id, l]));
  const posted = input.lines.map((l) => {
    const dl = byId.get(l.lineId);
    if (!dl) throw new PostingError("Line not on this claim");
    for (const [v, label] of [[l.paid, "paid"], [l.writeoff, "write-off"], [l.deductible, "deductible"]] as const) {
      if (!Number.isInteger(v) || v < 0) throw new PostingError(`${dl.code} ${label}: must be zero or more`);
    }
    if (l.paid + l.writeoff + (dl.priorPaidCents ?? 0) > dl.feeCents) throw new PostingError(`${dl.code}: paid + write-off is more than the ${money(dl.feeCents)} fee`);
    return { dl, ...l };
  });
  if (posted.length !== dbLines.length || new Set(posted.map((p) => p.dl.id)).size !== dbLines.length) throw new PostingError("Enter every line on the claim (0 if nothing was paid)");
  const totalPaid = posted.reduce((a, p) => a + p.paid, 0);
  const totalWriteoff = posted.reduce((a, p) => a + p.writeoff, 0);
  const denied = totalPaid === 0 && posted.every((p) => p.denialReason);

  const [patient] = await db.select().from(s.patients).where(eq(s.patients.id, c.patientId));
  const [carrier] = await db.select().from(s.carriers).where(eq(s.carriers.id, c.carrierId));
  const paymentId = await db.transaction(async (tx) => {
    // claim the claim first: a second click (or a second ERA) finds it already paid and stops
    const moved = await tx
      .update(s.claims)
      .set({ status: denied ? "denied" : "paid", paidOn: input.paidOn, paymentReference: input.reference, remittanceId: input.remittanceId ?? null, ...(input.payerClaimNumber && !c.payerClaimNumber ? { payerClaimNumber: input.payerClaimNumber } : {}) })
      .where(and(eq(s.claims.id, c.id), inArray(s.claims.status, ["sent", "accepted"])))
      .returning({ id: s.claims.id });
    if (!moved.length) throw new PostingError("This claim was just posted — refresh the page");
    for (const p of posted) {
      await tx
        .update(s.claimLines)
        .set({ paidCents: p.paid, writeoffCents: p.writeoff, deductibleCents: p.deductible, denialReason: p.denialReason })
        .where(eq(s.claimLines.id, p.dl.id));
      if (c.ordinal === 1) {
        await tx.update(s.chartEntries).set({ insEstimateCents: p.paid, dedAppliedCents: p.deductible }).where(eq(s.chartEntries.id, p.dl.chartEntryId));
      }
    }
    const guarantorId = patient.guarantorId ?? patient.id;
    const base = { practiceId, patientId: patient.id, guarantorId, postedOn: input.paidOn, claimId: c.id, providerId: c.providerId, createdBy: userId };
    let payId: number | null = null;
    if (totalPaid > 0) {
      const [pay] = await tx
        .insert(s.payments)
        .values({ practiceId, source: "insurance", guarantorId, carrierId: carrier.id, claimId: c.id, method: input.method, reference: input.reference, amountCents: totalPaid, receivedOn: input.paidOn, remittanceId: input.remittanceId ?? null, createdBy: userId })
        .returning({ id: s.payments.id });
      payId = pay.id;
      await tx.insert(s.ledgerEntries).values({ ...base, kind: "insurance_payment", amountCents: -totalPaid, description: `${carrier.name} payment — claim #${c.id}`, method: input.method, reference: input.reference, paymentId: pay.id });
    }
    if (totalWriteoff > 0) {
      await tx.insert(s.ledgerEntries).values({ ...base, kind: "adjustment", amountCents: -totalWriteoff, description: `Insurance write-off — claim #${c.id}` });
    }
    return payId;
  });
  return { paidCents: totalPaid, writeoffCents: totalWriteoff, denied, paymentId };
}
