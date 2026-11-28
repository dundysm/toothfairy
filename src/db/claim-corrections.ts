import { and, eq, inArray, isNull, ne, notInArray, sql } from "drizzle-orm";
import * as s from "./schema";
import type { AnyDb } from "./recall-setup";

/*
 * Corrected claims in the database.
 *
 * - startCorrection: a new draft that will replace a claim the payer already
 *   has (837 frequency 7). The original keeps counting until the correction
 *   is sent; then it becomes "replaced" (markReplaced).
 * - recoupClaim: the payer took back what it paid on a replaced claim (it
 *   pays the corrected one instead). The original's insurance payment and
 *   write-off are reversed in the ledger; the deposit it came in stays as it
 *   was, because that money really arrived.
 */

export class CorrectionError extends Error {}

type Db = AnyDb;
type Tx = Parameters<Parameters<AnyDb["transaction"]>[0]>[0];

const LIVE_FOR_CORRECTION = ["sent", "accepted", "paid", "denied"] as const;

async function claimOf(db: Db | Tx, practiceId: number, claimId: number) {
  const [c] = await db.select().from(s.claims).where(and(eq(s.claims.practiceId, practiceId), eq(s.claims.id, claimId)));
  if (!c) throw new CorrectionError("Claim not found");
  return c;
}

/** The correction in progress (or sent) for a claim, if any. */
export async function replacementOf(db: Db, claimId: number) {
  const [r] = await db
    .select({ id: s.claims.id, status: s.claims.status })
    .from(s.claims)
    .where(and(eq(s.claims.replacesClaimId, claimId), ne(s.claims.status, "void")));
  return r ?? null;
}

export async function startCorrection(db: Db, practiceId: number, claimId: number) {
  const c = await claimOf(db, practiceId, claimId);
  if (c.kind !== "claim") throw new CorrectionError("Pre-authorizations aren't corrected — send a new one");
  if (!(LIVE_FOR_CORRECTION as readonly string[]).includes(c.status)) {
    throw new CorrectionError(c.status === "draft" ? "This claim hasn't been sent — just edit it" : `A ${c.status} claim can't be corrected`);
  }
  const existing = await replacementOf(db, c.id);
  if (existing) throw new CorrectionError(`Corrected claim #${existing.id} already exists for this claim`);
  const [secondary] = await db
    .select({ id: s.claims.id })
    .from(s.claims)
    .where(and(eq(s.claims.primaryClaimId, c.id), ne(s.claims.status, "void")));
  if (secondary) throw new CorrectionError(`Secondary claim #${secondary.id} was billed from this one — void it first, then bill secondary again after the correction is paid`);

  const lines = await db.select().from(s.claimLines).where(eq(s.claimLines.claimId, c.id));
  return db.transaction(async (tx) => {
    const [n] = await tx
      .insert(s.claims)
      .values({
        practiceId,
        patientId: c.patientId,
        kind: "claim",
        ordinal: c.ordinal,
        patientInsuranceId: c.patientInsuranceId,
        planId: c.planId,
        carrierId: c.carrierId,
        providerId: c.providerId,
        primaryClaimId: c.primaryClaimId,
        note: c.note,
        replacesClaimId: c.id,
        replacesPayerClaimNumber: c.payerClaimNumber,
      })
      .returning({ id: s.claims.id });
    if (lines.length) {
      await tx.insert(s.claimLines).values(
        lines
          .sort((a, b) => a.id - b.id)
          .map((l) => ({
            claimId: n.id,
            chartEntryId: l.chartEntryId,
            procedureCodeId: l.procedureCodeId,
            code: l.code,
            description: l.description,
            tooth: l.tooth,
            surfaces: l.surfaces,
            area: l.area,
            serviceDate: l.serviceDate,
            feeCents: l.feeCents,
            expectedCents: l.expectedCents,
            priorPaidCents: l.priorPaidCents,
          })),
      );
    }
    return n.id;
  });
}

/** When a correction is sent: its original becomes "replaced". Call inside the send transaction. */
export async function markReplaced(tx: Tx, practiceId: number, correction: { id: number; replacesClaimId: number | null }) {
  if (correction.replacesClaimId == null) return null;
  const moved = await tx
    .update(s.claims)
    .set({ status: "replaced" })
    .where(and(eq(s.claims.practiceId, practiceId), eq(s.claims.id, correction.replacesClaimId), inArray(s.claims.status, [...LIVE_FOR_CORRECTION])))
    .returning({ id: s.claims.id });
  if (!moved.length) {
    const orig = await claimOf(tx, practiceId, correction.replacesClaimId);
    throw new CorrectionError(`The original claim #${orig.id} is ${orig.status} now, so there's nothing to replace — void this correction and send a new claim`);
  }
  return moved[0].id;
}

/** What the payer paid on a claim and hasn't been reversed: what a take-back would undo. */
export async function standingPosting(db: Db | Tx, claimId: number) {
  const all = await db.select().from(s.ledgerEntries).where(eq(s.ledgerEntries.claimId, claimId));
  const reversed = new Set(all.map((e) => e.reversesId).filter((x): x is number => x != null));
  const standing = all.filter((e) => e.reversesId == null && !reversed.has(e.id) && (e.kind === "insurance_payment" || e.kind === "adjustment"));
  return {
    entries: standing,
    paidCents: 0 - standing.filter((e) => e.kind === "insurance_payment").reduce((a, e) => a + e.amountCents, 0),
    writeoffCents: 0 - standing.filter((e) => e.kind === "adjustment").reduce((a, e) => a + e.amountCents, 0),
  };
}

/** The payer took back its payment on a replaced claim. Reverses the original's payment and write-off. */
export async function recoupClaim(db: Db, practiceId: number, userId: number | null, claimId: number, opts: { postedOn: string; remittanceId?: number | null }) {
  const c = await claimOf(db, practiceId, claimId);
  if (c.status !== "replaced") throw new CorrectionError("Only a claim that a corrected claim replaced can have its payment taken back here — otherwise use Undo payment");
  if (c.recoupedOn) throw new CorrectionError("The payment on this claim was already taken back");
  return db.transaction(async (tx) => {
    const done = await tx
      .update(s.claims)
      .set({ recoupedOn: opts.postedOn, recoupRemittanceId: opts.remittanceId ?? null })
      .where(and(eq(s.claims.id, c.id), isNull(s.claims.recoupedOn)))
      .returning({ id: s.claims.id });
    if (!done.length) throw new CorrectionError("The payment on this claim was just taken back — refresh the page");
    const st = await standingPosting(tx, c.id);
    for (const e of st.entries) {
      await tx.insert(s.ledgerEntries).values({
        practiceId: e.practiceId,
        patientId: e.patientId,
        guarantorId: e.guarantorId,
        kind: e.kind,
        amountCents: -e.amountCents,
        postedOn: opts.postedOn,
        description: `Payer took back: ${e.description}`,
        claimId: c.id,
        providerId: e.providerId,
        paymentId: e.paymentId,
        reversesId: e.id,
        createdBy: userId,
      });
    }
    return { paidCents: st.paidCents, writeoffCents: st.writeoffCents };
  });
}

/** Lines a draft can take on: the patient's unbilled work, plus anything on the claim it replaces. */
export async function addableEntryIds(db: Db, practiceId: number, claim: { id: number; patientId: number; replacesClaimId: number | null }) {
  const onThis = new Set((await db.select({ e: s.claimLines.chartEntryId }).from(s.claimLines).where(eq(s.claimLines.claimId, claim.id))).map((r) => r.e));
  const fromOriginal = claim.replacesClaimId
    ? (await db.select({ e: s.claimLines.chartEntryId }).from(s.claimLines).where(eq(s.claimLines.claimId, claim.replacesClaimId))).map((r) => r.e)
    : [];
  const billed = db
    .select({ id: s.claimLines.chartEntryId })
    .from(s.claimLines)
    .innerJoin(s.claims, eq(s.claims.id, s.claimLines.claimId))
    .where(and(eq(s.claims.practiceId, practiceId), eq(s.claims.kind, "claim"), eq(s.claims.ordinal, 1), sql`${s.claims.status} not in ('void','replaced')`));
  const unbilled = await db
    .select({ id: s.chartEntries.id })
    .from(s.chartEntries)
    .innerJoin(s.procedureCodes, eq(s.procedureCodes.id, s.chartEntries.procedureCodeId))
    .where(
      and(
        eq(s.chartEntries.practiceId, practiceId),
        eq(s.chartEntries.patientId, claim.patientId),
        eq(s.chartEntries.status, "completed"),
        sql`${s.chartEntries.feeCents} > 0`,
        sql`${s.procedureCodes.category} <> 'condition'`,
        notInArray(s.chartEntries.id, billed),
      ),
    );
  return [...new Set([...unbilled.map((u) => u.id), ...fromOriginal])].filter((e) => !onThis.has(e));
}
