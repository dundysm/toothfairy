"use server";

import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { schema as s } from "@/db";
import { blocking, checkClaim } from "@/lib/claim-check";
import { estimate } from "@/lib/estimate";
import { parseMoney } from "@/lib/money";
import { assertOpen, audit, requirePermission, type Ctx } from "@/lib/session";
import { getClaim, getUnbilled } from "@/server/claims";
import { postClaimLines } from "@/db/claim-posting";
import { estimateEntries, getCoverageInputs, getPlans } from "@/server/plans";
import { addableEntryIds, CorrectionError, markReplaced, recoupClaim, startCorrection } from "@/db/claim-corrections";
import { checkLocation } from "@/lib/claim-correction";

export type ClaimResult = { ok: true; id?: number; ids?: number[]; count?: number } | { ok: false; error: string; issues?: string[] };

const id = z.coerce.number().int().positive();

function fail(e: unknown): ClaimResult {
  unstable_rethrow(e);
  if (e instanceof z.ZodError) return { ok: false, error: e.issues[0].message };
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

async function ownClaim(ctx: Ctx, claimId: number) {
  const [c] = await ctx.db.select().from(s.claims).where(and(eq(s.claims.practiceId, ctx.practiceId), eq(s.claims.id, claimId)));
  if (!c) throw new Error("Claim not found");
  return c;
}

async function coverageFor(ctx: Ctx, patientId: number, ordinal: 1 | 2) {
  const [cov] = await ctx.db
    .select({ cov: s.patientInsurance, plan: s.insurancePlans })
    .from(s.patientInsurance)
    .innerJoin(s.insurancePlans, eq(s.insurancePlans.id, s.patientInsurance.planId))
    .where(and(eq(s.patientInsurance.practiceId, ctx.practiceId), eq(s.patientInsurance.patientId, patientId), eq(s.patientInsurance.ordinal, ordinal)));
  return cov ?? null;
}

// ---------------------------------------------------------------- create

/**
 * Bill completed procedures to the patient's primary insurance.
 * One claim per treating provider (payers want one rendering dentist per claim).
 */
async function createPrimaryClaims(ctx: Ctx, patientId: number, entryIds: number[]) {
  const unbilled = new Map((await getUnbilled(ctx, patientId)).map((u) => [u.id, u]));
  const missing = entryIds.filter((e) => !unbilled.has(e));
  if (missing.length) throw new Error("Some procedures are already billed or can't be billed");
  const cov = await coverageFor(ctx, patientId, 1);
  if (!cov) throw new Error("This patient has no primary insurance on file");
  const [carrier] = await ctx.db.select().from(s.carriers).where(eq(s.carriers.id, cov.plan.carrierId));

  const entries = await ctx.db
    .select({ entry: s.chartEntries, code: s.procedureCodes })
    .from(s.chartEntries)
    .innerJoin(s.procedureCodes, eq(s.procedureCodes.id, s.chartEntries.procedureCodeId))
    .where(and(eq(s.chartEntries.practiceId, ctx.practiceId), inArray(s.chartEntries.id, entryIds)));
  // procedures completed before estimates were snapshotted: estimate now
  const unestimated = entries.filter((e) => e.entry.insEstimateCents == null).map((e) => e.entry.id);
  const fresh = await estimateEntries(ctx, patientId, unestimated);
  const byProvider = new Map<number | null, typeof entries>();
  for (const e of entries) byProvider.set(e.entry.providerId, [...(byProvider.get(e.entry.providerId) ?? []), e]);

  const ids: number[] = [];
  await ctx.db.transaction(async (tx) => {
    for (const [providerId, group] of byProvider) {
      const [claim] = await tx
        .insert(s.claims)
        .values({ practiceId: ctx.practiceId, patientId, kind: "claim", ordinal: 1, patientInsuranceId: cov.cov.id, planId: cov.plan.id, carrierId: carrier.id, providerId })
        .returning({ id: s.claims.id });
      await tx.insert(s.claimLines).values(
        group.map(({ entry, code }) => ({
          claimId: claim.id,
          chartEntryId: entry.id,
          procedureCodeId: code.id,
          code: code.code,
          description: code.description,
          tooth: entry.tooth,
          surfaces: entry.surfaces,
          area: entry.area,
          serviceDate: entry.completedOn,
          feeCents: entry.feeCents,
          expectedCents: entry.insEstimateCents ?? fresh.get(entry.id)?.ins ?? 0,
        })),
      );
      ids.push(claim.id);
    }
  });
  for (const cid of ids) await audit(ctx, "create", "claim", cid, { patientId, lines: entryIds.length });
  return ids;
}

export async function createClaim(patientId: number, entryIds: number[]): Promise<ClaimResult> {
  try {
    const ctx = await requirePermission("claims.manage");
    const ids = await createPrimaryClaims(ctx, id.parse(patientId), z.array(id).min(1, "Pick at least one procedure").parse(entryIds));
    refresh();
    return { ok: true, id: ids[0], ids };
  } catch (e) {
    return fail(e);
  }
}

/** Batch: bill every unbilled procedure for every insured patient. */
export async function createAllUnbilledClaims(): Promise<ClaimResult> {
  try {
    const ctx = await requirePermission("claims.manage");
    const rows = (await getUnbilled(ctx)).filter((r) => r.hasCoverage);
    const byPatient = new Map<number, number[]>();
    for (const r of rows) byPatient.set(r.patientId, [...(byPatient.get(r.patientId) ?? []), r.id]);
    const ids: number[] = [];
    for (const [pid, entryIds] of byPatient) ids.push(...(await createPrimaryClaims(ctx, pid, entryIds)));
    refresh();
    return { ok: true, ids, count: ids.length };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- send / track

export async function markClaimSent(claimId: number, method: "paper" | "electronic"): Promise<ClaimResult> {
  try {
    const ctx = await requirePermission("claims.manage");
    const c = await ownClaim(ctx, id.parse(claimId));
    const m = z.enum(["paper", "electronic"]).parse(method);
    if (c.status !== "draft") throw new Error(`Claim is already ${c.status}`);
    const detail = (await getClaim(ctx, c.id))!;
    const issues = checkClaim(detail.data, { electronic: m === "electronic" });
    if (blocking(issues)) {
      return { ok: false, error: "Fix these before sending:", issues: issues.filter((i) => i.level === "error").map((i) => `${i.where}: ${i.message}`) };
    }
    const replaced = await ctx.db.transaction(async (tx) => {
      const moved = await tx.update(s.claims).set({ status: "sent", sendMethod: m, sentAt: new Date() }).where(and(eq(s.claims.id, c.id), eq(s.claims.status, "draft"))).returning({ id: s.claims.id });
      if (!moved.length) throw new Error("This claim was just sent — refresh the page");
      return markReplaced(tx, ctx.practiceId, c);
    });
    await audit(ctx, "send", "claim", c.id, { method: m, ...(replaced ? { replaces: replaced } : {}) });
    if (replaced) await audit(ctx, "replaced", "claim", replaced, { by: c.id });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function markClaimAccepted(claimId: number, payerClaimNumber: string): Promise<ClaimResult> {
  try {
    const ctx = await requirePermission("claims.manage");
    const c = await ownClaim(ctx, id.parse(claimId));
    if (c.status !== "sent") throw new Error("Only sent claims can be marked accepted");
    const num = z.string().trim().max(50).parse(payerClaimNumber ?? "") || null;
    await ctx.db.update(s.claims).set({ status: "accepted", payerClaimNumber: num }).where(eq(s.claims.id, c.id));
    await audit(ctx, "accepted", "claim", c.id, { payerClaimNumber: num });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function voidClaim(claimId: number): Promise<ClaimResult> {
  try {
    const ctx = await requirePermission("claims.manage");
    const c = await ownClaim(ctx, id.parse(claimId));
    if (!["draft", "sent", "accepted"].includes(c.status)) throw new Error(`A ${c.status} claim can't be voided — undo its payment first`);
    await ctx.db.update(s.claims).set({ status: "void" }).where(eq(s.claims.id, c.id));
    await audit(ctx, "void", "claim", c.id, { from: c.status });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- payment posting (EOB)

const lineInput = z.object({
  lineId: id,
  paid: z.string().optional(),
  writeoff: z.string().optional(),
  deductible: z.string().optional(),
  denialReason: z.string().trim().max(200).optional(),
});

const cents = (v: string | undefined, label: string) => {
  if (!v || !v.trim()) return 0;
  const c = parseMoney(v);
  if (c == null) throw new Error(`${label}: enter an amount like 120 or 120.50`);
  return c;
};

/**
 * Post an EOB: per-line paid / write-off / deductible / denial.
 * Ledger: one insurance payment (−paid) and one write-off adjustment (−write-off), both linked to the claim.
 * Primary claims also replace the procedure's estimate snapshot with what was actually paid,
 * so "benefits used this year" becomes real.
 */
export async function postClaimPayment(input: { claimId: number; paidOn: string; reference: string; method?: string; payerClaimNumber?: string; recoupOriginal?: boolean; lines: z.input<typeof lineInput>[] }): Promise<ClaimResult> {
  try {
    const ctx = await requirePermission("claims.manage");
    if (!ctx.can("ledger.post")) throw new Error("Your role can't post payments");
    const c = await ownClaim(ctx, id.parse(input.claimId));
    if (c.kind !== "claim") throw new Error("Use 'Record result' for pre-authorizations");
    if (!["sent", "accepted"].includes(c.status)) throw new Error(c.status === "draft" ? "Mark the claim as sent first" : `Claim is ${c.status}`);
    const paidOn = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Payment date is required").parse(input.paidOn);
    const reference = z.string().trim().max(60).parse(input.reference ?? "") || null;
    const method = z.enum(["eft", "check", "card", "other"]).default("eft").parse(input.method || undefined);
    assertOpen(ctx, paidOn);
    const lines = z.array(lineInput).parse(input.lines);
    const payerClaimNumber = z.string().trim().max(50).parse(input.payerClaimNumber ?? "") || null;
    // a corrected claim whose original was paid: the payer usually takes that payment back as it pays this one
    let recoup: number | null = null;
    if (input.recoupOriginal && c.replacesClaimId) {
      const orig = await ownClaim(ctx, c.replacesClaimId);
      if (orig.status !== "replaced") throw new Error(`Original claim #${orig.id} isn't replaced yet`);
      if (!orig.recoupedOn) recoup = orig.id;
    }
    const dbLines = await ctx.db.select({ id: s.claimLines.id, code: s.claimLines.code }).from(s.claimLines).where(eq(s.claimLines.claimId, c.id));
    const codeOf = new Map(dbLines.map((l) => [l.id, l.code]));
    const r = await postClaimLines(ctx.db, ctx.practiceId, ctx.user.id, c.id, {
      paidOn,
      reference,
      method,
      payerClaimNumber,
      lines: lines.map((l) => {
        const code = codeOf.get(l.lineId) ?? "Line";
        return { lineId: l.lineId, paid: cents(l.paid, `${code} paid`), writeoff: cents(l.writeoff, `${code} write-off`), deductible: cents(l.deductible, `${code} deductible`), denialReason: l.denialReason || null };
      }),
    });
    await audit(ctx, r.denied ? "deny" : "post_payment", "claim", c.id, { paidCents: r.paidCents, writeoffCents: r.writeoffCents });
    if (recoup != null) {
      const back = await recoupClaim(ctx.db, ctx.practiceId, ctx.user.id, recoup, { postedOn: paidOn });
      await audit(ctx, "take_back", "claim", recoup, { ...back, with: c.id });
    }
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Undo a posted EOB: reverses its ledger entries and returns the claim to sent. */
export async function undoClaimPayment(claimId: number): Promise<ClaimResult> {
  try {
    const ctx = await requirePermission("claims.manage");
    if (!ctx.can("ledger.post")) throw new Error("Your role can't change payments");
    const c = await ownClaim(ctx, id.parse(claimId));
    if (!["paid", "denied"].includes(c.status)) throw new Error("No payment posted on this claim");
    const [secondary] = await ctx.db.select({ id: s.claims.id }).from(s.claims).where(and(eq(s.claims.primaryClaimId, c.id), sql`${s.claims.status} <> 'void'`));
    if (secondary) throw new Error(`Void secondary claim #${secondary.id} first`);
    const entries = await ctx.db
      .select()
      .from(s.ledgerEntries)
      .where(and(eq(s.ledgerEntries.claimId, c.id), isNull(s.ledgerEntries.reversesId)));
    const reversed = new Set(
      (await ctx.db.select({ r: s.ledgerEntries.reversesId }).from(s.ledgerEntries).where(eq(s.ledgerEntries.claimId, c.id))).map((x) => x.r),
    );
    const lines = await ctx.db.select().from(s.claimLines).where(eq(s.claimLines.claimId, c.id));
    assertOpen(ctx, ctx.today);
    await ctx.db.transaction(async (tx) => {
      await tx
        .update(s.payments)
        .set({ voidedAt: new Date(), voidedBy: ctx.user.id, voidReason: "Claim payment undone" })
        .where(and(eq(s.payments.claimId, c.id), isNull(s.payments.voidedAt)));
      for (const e of entries) {
        if (reversed.has(e.id)) continue;
        await tx.insert(s.ledgerEntries).values({
          practiceId: e.practiceId,
          patientId: e.patientId,
          guarantorId: e.guarantorId,
          kind: e.kind,
          amountCents: -e.amountCents,
          postedOn: ctx.today,
          description: `Reversal: ${e.description}`,
          claimId: c.id,
          paymentId: e.paymentId,
          reversesId: e.id,
          createdBy: ctx.user.id,
        });
      }
      for (const l of lines) {
        await tx.update(s.claimLines).set({ paidCents: null, writeoffCents: null, deductibleCents: null, denialReason: null }).where(eq(s.claimLines.id, l.id));
        if (c.ordinal === 1) await tx.update(s.chartEntries).set({ insEstimateCents: l.expectedCents }).where(eq(s.chartEntries.id, l.chartEntryId));
      }
      await tx.update(s.claims).set({ status: "sent", paidOn: null, paymentReference: null, remittanceId: null }).where(eq(s.claims.id, c.id));
    });
    await audit(ctx, "undo_payment", "claim", c.id);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- secondary

export async function createSecondaryClaim(primaryClaimId: number): Promise<ClaimResult> {
  try {
    const ctx = await requirePermission("claims.manage");
    const detail = await getClaim(ctx, id.parse(primaryClaimId));
    if (!detail) throw new Error("Claim not found");
    if (!detail.canCreateSecondary) throw new Error("A secondary claim needs a paid (or denied) primary, secondary coverage, and no existing secondary claim");
    const cov = await coverageFor(ctx, detail.patient.id, 2);
    if (!cov) throw new Error("No secondary coverage");
    const [carrier] = await ctx.db.select().from(s.carriers).where(eq(s.carriers.id, cov.plan.carrierId));

    // expected secondary payment: its normal benefit, capped by what primary left
    const covIn = await getCoverageInputs(ctx, detail.patient.id);
    const est = estimate(
      detail.lines.map((l) => ({ id: l.id, procedureCodeId: l.procedureCodeId, category: l.category, feeCents: l.feeCents })),
      null,
      covIn.secondary,
    );
    const expected = new Map(est.lines.map((l) => [l.id, l.secondaryCents]));

    const claimId = await ctx.db.transaction(async (tx) => {
      const [claim] = await tx
        .insert(s.claims)
        .values({
          practiceId: ctx.practiceId,
          patientId: detail.patient.id,
          kind: "claim",
          ordinal: 2,
          patientInsuranceId: cov.cov.id,
          planId: cov.plan.id,
          carrierId: carrier.id,
          providerId: detail.claim.providerId,
          primaryClaimId: detail.claim.id,
        })
        .returning({ id: s.claims.id });
      await tx.insert(s.claimLines).values(
        detail.lines.map((l) => {
          const left = Math.max(0, l.feeCents - (l.paidCents ?? 0) - (l.writeoffCents ?? 0));
          return {
            claimId: claim.id,
            chartEntryId: l.chartEntryId,
            procedureCodeId: l.procedureCodeId,
            code: l.code,
            description: l.description,
            tooth: l.tooth,
            surfaces: l.surfaces,
            area: l.area,
            serviceDate: l.serviceDate,
            feeCents: l.feeCents,
            priorPaidCents: l.paidCents ?? 0,
            expectedCents: Math.min(expected.get(l.id) ?? 0, left),
          };
        }),
      );
      return claim.id;
    });
    await audit(ctx, "create", "claim", claimId, { secondaryOf: detail.claim.id });
    refresh();
    return { ok: true, id: claimId };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- pre-authorization

export async function createPredetermination(planId: number): Promise<ClaimResult> {
  try {
    const ctx = await requirePermission("claims.manage");
    const [tp] = await ctx.db.select().from(s.treatmentPlans).where(and(eq(s.treatmentPlans.practiceId, ctx.practiceId), eq(s.treatmentPlans.id, id.parse(planId))));
    if (!tp) throw new Error("Treatment plan not found");
    const plan = (await getPlans(ctx, tp.patientId)).find((p) => p.id === tp.id)!;
    const open = plan.lines.filter((l) => l.status === "planned");
    if (!open.length) throw new Error("No open procedures on this plan");
    const cov = await coverageFor(ctx, tp.patientId, 1);
    if (!cov) throw new Error("This patient has no primary insurance on file");
    const [carrier] = await ctx.db.select().from(s.carriers).where(eq(s.carriers.id, cov.plan.carrierId));
    const est = new Map(plan.estimate.lines.map((l) => [l.id, l.primaryCents]));
    const [entryProv] = await ctx.db.select({ p: s.chartEntries.providerId }).from(s.chartEntries).where(eq(s.chartEntries.id, open[0].id));

    const claimId = await ctx.db.transaction(async (tx) => {
      const [claim] = await tx
        .insert(s.claims)
        .values({ practiceId: ctx.practiceId, patientId: tp.patientId, kind: "predetermination", ordinal: 1, patientInsuranceId: cov.cov.id, planId: cov.plan.id, carrierId: carrier.id, providerId: entryProv?.p ?? null, treatmentPlanId: tp.id })
        .returning({ id: s.claims.id });
      await tx.insert(s.claimLines).values(
        open.map((l) => ({
          claimId: claim.id,
          chartEntryId: l.id,
          procedureCodeId: l.procedureCodeId,
          code: l.code,
          description: l.description,
          tooth: l.tooth,
          surfaces: l.surfaces,
          area: l.area,
          serviceDate: null,
          feeCents: l.feeCents,
          expectedCents: est.get(l.id) ?? 0,
        })),
      );
      return claim.id;
    });
    await audit(ctx, "create", "claim", claimId, { predeterminationFor: tp.id });
    refresh();
    return { ok: true, id: claimId };
  } catch (e) {
    return fail(e);
  }
}

export async function recordPredetermination(input: { claimId: number; payerClaimNumber: string; lines: { lineId: number; approved: string }[] }): Promise<ClaimResult> {
  try {
    const ctx = await requirePermission("claims.manage");
    const c = await ownClaim(ctx, id.parse(input.claimId));
    if (c.kind !== "predetermination") throw new Error("Not a pre-authorization");
    if (!["sent", "accepted", "received"].includes(c.status)) throw new Error("Mark it as sent first");
    const lines = await ctx.db.select().from(s.claimLines).where(eq(s.claimLines.claimId, c.id));
    const ids = new Set(lines.map((l) => l.id));
    const vals = input.lines.map((l) => {
      if (!ids.has(l.lineId)) throw new Error("Line not on this claim");
      return { lineId: l.lineId, approved: cents(l.approved, "Approved amount") };
    });
    await ctx.db.transaction(async (tx) => {
      for (const v of vals) await tx.update(s.claimLines).set({ approvedCents: v.approved }).where(eq(s.claimLines.id, v.lineId));
      await tx
        .update(s.claims)
        .set({ status: "received", payerClaimNumber: z.string().trim().max(50).parse(input.payerClaimNumber ?? "") || c.payerClaimNumber })
        .where(eq(s.claims.id, c.id));
    });
    await audit(ctx, "record_predetermination", "claim", c.id);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- corrections & resubmission

function correctionFail(e: unknown): ClaimResult {
  if (e instanceof CorrectionError) return { ok: false, error: e.message };
  return fail(e);
}

/** Start a corrected claim that replaces this one with the payer (837 frequency 7). */
export async function correctClaim(claimId: number): Promise<ClaimResult> {
  try {
    const ctx = await requirePermission("claims.manage");
    const c = await ownClaim(ctx, id.parse(claimId));
    const newId = await startCorrection(ctx.db, ctx.practiceId, c.id);
    await audit(ctx, "create", "claim", newId, { corrects: c.id });
    refresh();
    return { ok: true, id: newId };
  } catch (e) {
    return correctionFail(e);
  }
}

/** The clearinghouse or payer rejected it before taking it in: back to draft to fix and send again. */
export async function rejectClaim(claimId: number, reason: string): Promise<ClaimResult> {
  try {
    const ctx = await requirePermission("claims.manage");
    const c = await ownClaim(ctx, id.parse(claimId));
    if (c.status !== "sent") throw new Error(c.status === "accepted" ? "The payer accepted this claim — send a corrected claim instead" : `A ${c.status} claim can't go back to draft`);
    const why = z.string().trim().min(1, "Say why it was rejected (from the rejection report)").max(300).parse(reason ?? "");
    await ctx.db.update(s.claims).set({ status: "draft", sendMethod: null, rejectedAt: new Date(), rejectReason: why }).where(and(eq(s.claims.id, c.id), eq(s.claims.status, "sent")));
    await audit(ctx, "rejected", "claim", c.id, { reason: why });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** No answer from the payer: record that it was sent again (print or download it again to send). */
export async function resendClaim(claimId: number): Promise<ClaimResult> {
  try {
    const ctx = await requirePermission("claims.manage");
    const c = await ownClaim(ctx, id.parse(claimId));
    if (!["sent", "accepted"].includes(c.status)) throw new Error(`A ${c.status} claim isn't waiting on the payer`);
    await ctx.db.update(s.claims).set({ resentAt: new Date(), resendCount: sql`${s.claims.resendCount} + 1` }).where(eq(s.claims.id, c.id));
    await audit(ctx, "resend", "claim", c.id, { count: c.resendCount + 1 });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** The payer took back what it paid on a replaced claim. */
export async function takeBackPayment(claimId: number, postedOn: string): Promise<ClaimResult> {
  try {
    const ctx = await requirePermission("claims.manage");
    if (!ctx.can("ledger.post")) throw new Error("Your role can't change payments");
    const c = await ownClaim(ctx, id.parse(claimId));
    const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the date").parse(postedOn);
    assertOpen(ctx, day);
    const back = await recoupClaim(ctx.db, ctx.practiceId, ctx.user.id, c.id, { postedOn: day });
    await audit(ctx, "take_back", "claim", c.id, back);
    refresh();
    return { ok: true };
  } catch (e) {
    return correctionFail(e);
  }
}

async function draftClaim(ctx: Ctx, claimId: number) {
  const c = await ownClaim(ctx, claimId);
  if (c.status !== "draft") throw new Error("Only a draft claim can be changed — send a corrected claim instead");
  return c;
}

async function draftLine(ctx: Ctx, lineId: number) {
  const [row] = await ctx.db
    .select({ line: s.claimLines, claim: s.claims, treatmentArea: s.procedureCodes.treatmentArea })
    .from(s.claimLines)
    .innerJoin(s.claims, eq(s.claims.id, s.claimLines.claimId))
    .innerJoin(s.procedureCodes, eq(s.procedureCodes.id, s.claimLines.procedureCodeId))
    .where(and(eq(s.claims.practiceId, ctx.practiceId), eq(s.claimLines.id, lineId)));
  if (!row) throw new Error("Line not found");
  if (row.claim.status !== "draft") throw new Error("Only a draft claim can be changed — send a corrected claim instead");
  return row;
}

/**
 * Fix a line on a draft: tooth / surfaces / quadrant (also fixed on the procedure in the chart,
 * so the next claim is right too) and the date of service (the claim only).
 */
export async function updateClaimLine(lineId: number, input: { tooth?: string; surfaces?: string; area?: string; serviceDate?: string }): Promise<ClaimResult> {
  try {
    const ctx = await requirePermission("claims.manage");
    const { line, claim, treatmentArea } = await draftLine(ctx, id.parse(lineId));
    const loc = checkLocation(line.code, treatmentArea, input);
    const date = claim.kind === "claim" ? z.string().regex(/^\d{4}-\d{2}-\d{2}$/, `${line.code}: enter the date of service`).parse(input.serviceDate ?? "") : null;
    if (date && date > ctx.today) throw new Error(`${line.code}: the date of service can't be in the future`);
    const before = { tooth: line.tooth, surfaces: line.surfaces, area: line.area, serviceDate: line.serviceDate };
    const moved = loc.tooth !== line.tooth || loc.surfaces !== line.surfaces || loc.area !== line.area;
    await ctx.db.transaction(async (tx) => {
      await tx.update(s.claimLines).set({ ...loc, serviceDate: date }).where(eq(s.claimLines.id, line.id));
      if (moved) await tx.update(s.chartEntries).set(loc).where(and(eq(s.chartEntries.practiceId, ctx.practiceId), eq(s.chartEntries.id, line.chartEntryId)));
    });
    await audit(ctx, "edit_line", "claim", claim.id, { lineId: line.id, before, after: { ...loc, serviceDate: date } });
    if (moved) await audit(ctx, "update", "chart_entry", line.chartEntryId, { from: "claim", before: { tooth: before.tooth, surfaces: before.surfaces, area: before.area }, after: loc });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Take a procedure off a draft (it goes back to Not yet billed). */
export async function removeClaimLine(lineId: number): Promise<ClaimResult> {
  try {
    const ctx = await requirePermission("claims.manage");
    const { line, claim } = await draftLine(ctx, id.parse(lineId));
    const [{ n }] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(s.claimLines).where(eq(s.claimLines.claimId, claim.id));
    if (n <= 1) throw new Error("That's the only procedure on the claim — void the claim instead");
    await ctx.db.delete(s.claimLines).where(eq(s.claimLines.id, line.id));
    await audit(ctx, "remove_line", "claim", claim.id, { lineId: line.id, code: line.code, chartEntryId: line.chartEntryId });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Add procedures to a draft primary claim: the patient's unbilled work, or lines of the claim it corrects. */
export async function addClaimLines(claimId: number, entryIds: number[]): Promise<ClaimResult> {
  try {
    const ctx = await requirePermission("claims.manage");
    const c = await draftClaim(ctx, id.parse(claimId));
    if (c.kind !== "claim" || c.ordinal !== 1) throw new Error("Procedures can only be added to a primary claim");
    const want = z.array(id).min(1, "Pick at least one procedure").parse(entryIds);
    const ok = new Set(await addableEntryIds(ctx.db, ctx.practiceId, c));
    if (want.some((e) => !ok.has(e))) throw new Error("Some of those procedures are already billed or can't be billed");
    const entries = await ctx.db
      .select({ entry: s.chartEntries, code: s.procedureCodes })
      .from(s.chartEntries)
      .innerJoin(s.procedureCodes, eq(s.procedureCodes.id, s.chartEntries.procedureCodeId))
      .where(and(eq(s.chartEntries.practiceId, ctx.practiceId), inArray(s.chartEntries.id, want)));
    const other = entries.find((e) => (e.entry.providerId ?? null) !== (c.providerId ?? null));
    if (other) throw new Error(`${other.code.code} was done by another dentist — payers want one treating dentist per claim, so bill it on its own claim`);
    const fresh = await estimateEntries(ctx, c.patientId, entries.filter((e) => e.entry.insEstimateCents == null).map((e) => e.entry.id));
    await ctx.db.insert(s.claimLines).values(
      entries.map(({ entry, code }) => ({
        claimId: c.id,
        chartEntryId: entry.id,
        procedureCodeId: code.id,
        code: code.code,
        description: code.description,
        tooth: entry.tooth,
        surfaces: entry.surfaces,
        area: entry.area,
        serviceDate: entry.completedOn,
        feeCents: entry.feeCents,
        expectedCents: entry.insEstimateCents ?? fresh.get(entry.id)?.ins ?? 0,
      })),
    );
    await audit(ctx, "add_lines", "claim", c.id, { chartEntryIds: want });
    refresh();
    return { ok: true, count: entries.length };
  } catch (e) {
    return fail(e);
  }
}

/** Remarks for the payer, and (on a corrected claim) the payer's number for the original. */
export async function saveClaimDetails(claimId: number, input: { remarks: string; originalPayerClaimNumber?: string }): Promise<ClaimResult> {
  try {
    const ctx = await requirePermission("claims.manage");
    const c = await draftClaim(ctx, id.parse(claimId));
    const remarks = z.string().trim().max(400, "Keep remarks under 400 characters").parse(input.remarks ?? "") || null;
    const orig = c.replacesClaimId ? z.string().trim().max(50).parse(input.originalPayerClaimNumber ?? "") || null : null;
    await ctx.db.update(s.claims).set({ note: remarks, ...(c.replacesClaimId ? { replacesPayerClaimNumber: orig } : {}) }).where(eq(s.claims.id, c.id));
    await audit(ctx, "edit", "claim", c.id, { remarks: !!remarks, ...(c.replacesClaimId ? { originalPayerClaimNumber: orig } : {}) });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
