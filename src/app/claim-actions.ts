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
import { estimateEntries, getCoverageInputs, getPlans } from "@/server/plans";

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
    await ctx.db.update(s.claims).set({ status: "sent", sendMethod: m, sentAt: new Date() }).where(eq(s.claims.id, c.id));
    await audit(ctx, "send", "claim", c.id, { method: m });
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
export async function postClaimPayment(input: { claimId: number; paidOn: string; reference: string; method?: string; lines: z.input<typeof lineInput>[] }): Promise<ClaimResult> {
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

    const dbLines = await ctx.db.select().from(s.claimLines).where(eq(s.claimLines.claimId, c.id));
    const byId = new Map(dbLines.map((l) => [l.id, l]));
    const posted = lines.map((l) => {
      const dl = byId.get(l.lineId);
      if (!dl) throw new Error("Line not on this claim");
      const paid = cents(l.paid, `${dl.code} paid`);
      const writeoff = cents(l.writeoff, `${dl.code} write-off`);
      const deductible = cents(l.deductible, `${dl.code} deductible`);
      const prior = dl.priorPaidCents ?? 0;
      if (paid + writeoff + prior > dl.feeCents) throw new Error(`${dl.code}: paid + write-off is more than the ${(dl.feeCents / 100).toFixed(2)} fee`);
      return { dl, paid, writeoff, deductible, denialReason: l.denialReason || null };
    });
    if (posted.length !== dbLines.length) throw new Error("Enter every line on the claim (0 if nothing was paid)");
    const totalPaid = posted.reduce((a, p) => a + p.paid, 0);
    const totalWriteoff = posted.reduce((a, p) => a + p.writeoff, 0);
    const denied = totalPaid === 0 && posted.every((p) => p.denialReason);

    const [patient] = await ctx.db.select().from(s.patients).where(eq(s.patients.id, c.patientId));
    const [carrier] = await ctx.db.select().from(s.carriers).where(eq(s.carriers.id, c.carrierId));
    await ctx.db.transaction(async (tx) => {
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
      const base = { practiceId: ctx.practiceId, patientId: patient.id, guarantorId, postedOn: paidOn, claimId: c.id, providerId: c.providerId, createdBy: ctx.user.id };
      if (totalPaid > 0) {
        // the check / EFT itself, so it can go on a deposit
        const [pay] = await tx
          .insert(s.payments)
          .values({ practiceId: ctx.practiceId, source: "insurance", guarantorId, carrierId: carrier.id, claimId: c.id, method, reference, amountCents: totalPaid, receivedOn: paidOn, createdBy: ctx.user.id })
          .returning({ id: s.payments.id });
        await tx.insert(s.ledgerEntries).values({ ...base, kind: "insurance_payment", amountCents: -totalPaid, description: `${carrier.name} payment — claim #${c.id}`, method, reference, paymentId: pay.id });
      }
      if (totalWriteoff > 0) {
        await tx.insert(s.ledgerEntries).values({ ...base, kind: "adjustment", amountCents: -totalWriteoff, description: `Insurance write-off — claim #${c.id}` });
      }
      await tx.update(s.claims).set({ status: denied ? "denied" : "paid", paidOn, paymentReference: reference }).where(eq(s.claims.id, c.id));
    });
    await audit(ctx, denied ? "deny" : "post_payment", "claim", c.id, { paidCents: totalPaid, writeoffCents: totalWriteoff });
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
      await tx.update(s.claims).set({ status: "sent", paidOn: null, paymentReference: null }).where(eq(s.claims.id, c.id));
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
