"use server";

import { and, eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { schema as s } from "@/db";
import { createPlan, runPlanCharges } from "@/db/payment-plans";
import { PlanError, termsFromForm, type PlanForm } from "@/lib/payment-plan";
import { isISODate } from "@/lib/dates";
import { audit, requirePermission } from "@/lib/session";

/*
 * Payment plans: set one up for an account, have the patient sign it,
 * cancel it, and post interest / late fees that have come due.
 */

export type PlanActionResult = { ok: true; id?: number; count?: number; cents?: number } | { ok: false; error: string };

const id = z.coerce.number().int().positive();
const MAX_SIGNATURE_BYTES = 300_000;

function fail(e: unknown): PlanActionResult {
  unstable_rethrow(e);
  if (e instanceof z.ZodError) return { ok: false, error: e.issues[0].message };
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

export async function createPaymentPlan(input: { guarantorId: number; form: PlanForm; startedOn: string; note?: string }): Promise<PlanActionResult> {
  try {
    const ctx = await requirePermission("ledger.post");
    const [g] = await ctx.db.select().from(s.patients).where(and(eq(s.patients.practiceId, ctx.practiceId), eq(s.patients.id, id.parse(input.guarantorId))));
    if (!g) throw new Error("Account not found");
    if ((g.guarantorId ?? g.id) !== g.id) throw new Error("Payment plans go on the account's guarantor");
    if (!isISODate(input.startedOn) || input.startedOn > ctx.today) throw new Error("The agreement date can't be in the future");
    const terms = termsFromForm(input.form);
    const note = z.string().trim().max(300).optional().parse(input.note) || null;
    const plan = await createPlan(ctx.db, ctx.practiceId, g.id, { ...terms, startedOn: input.startedOn, note }, ctx.user.id);
    await audit(ctx, "create", "payment_plan", plan.id, { guarantorId: g.id, principalCents: plan.principalCents, aprBps: plan.aprBps, installmentCents: plan.installmentCents, installments: plan.installments });
    refresh();
    return { ok: true, id: plan.id };
  } catch (e) {
    return fail(e);
  }
}

async function ownPlan(practiceId: number, db: Awaited<ReturnType<typeof requirePermission>>["db"], planId: number) {
  const [plan] = await db.select().from(s.paymentPlans).where(and(eq(s.paymentPlans.practiceId, practiceId), eq(s.paymentPlans.id, id.parse(planId))));
  if (!plan) throw new Error("Plan not found");
  return plan;
}

export async function signPaymentPlan(input: { planId: number; signedName: string; signature: string }): Promise<PlanActionResult> {
  try {
    const ctx = await requirePermission("ledger.post");
    const plan = await ownPlan(ctx.practiceId, ctx.db, input.planId);
    if (plan.status !== "active") throw new Error(`This plan is ${plan.status}`);
    if (plan.signedAt) throw new Error("This plan is already signed");
    const signedName = z.string().trim().min(2, "Type the signer's name").max(120).parse(input.signedName);
    const signature = z.string().startsWith("data:image/png;base64,", "Signature missing").max(MAX_SIGNATURE_BYTES, "Signature image too large").parse(input.signature);
    await ctx.db.update(s.paymentPlans).set({ signedName, signature, signedAt: new Date() }).where(eq(s.paymentPlans.id, plan.id));
    await audit(ctx, "sign", "payment_plan", plan.id, { signedName });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Signed on paper instead: record who signed, no image. */
export async function markPlanSignedOnPaper(input: { planId: number; signedName: string }): Promise<PlanActionResult> {
  try {
    const ctx = await requirePermission("ledger.post");
    const plan = await ownPlan(ctx.practiceId, ctx.db, input.planId);
    if (plan.signedAt) throw new Error("This plan is already signed");
    const signedName = z.string().trim().min(2, "Type the signer's name").max(120).parse(input.signedName);
    await ctx.db.update(s.paymentPlans).set({ signedName, signedAt: new Date() }).where(eq(s.paymentPlans.id, plan.id));
    await audit(ctx, "sign_on_paper", "payment_plan", plan.id, { signedName });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** End a plan early. What's left of it stays on the account as an ordinary balance. */
export async function cancelPaymentPlan(planId: number, reason: string): Promise<PlanActionResult> {
  try {
    const ctx = await requirePermission("ledger.post");
    const why = z.string().trim().min(3, "Say why the plan is being cancelled").max(200).parse(reason);
    const plan = await ownPlan(ctx.practiceId, ctx.db, planId);
    if (plan.status !== "active") throw new Error(`This plan is already ${plan.status}`);
    await ctx.db.update(s.paymentPlans).set({ status: "cancelled", endedAt: new Date(), endedBy: ctx.user.id, endReason: why }).where(eq(s.paymentPlans.id, plan.id));
    await audit(ctx, "cancel", "payment_plan", plan.id, { reason: why });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Post every plan's interest and late fees that have come due (the daily job does this too). */
export async function postPlanChargesNow(): Promise<PlanActionResult> {
  try {
    const ctx = await requirePermission("ledger.post");
    if (ctx.practice.closedThrough && ctx.today <= ctx.practice.closedThrough) throw new PlanError("Today is closed. Reopen it to post plan charges.");
    const r = await runPlanCharges(ctx.db, ctx.practice, ctx.today, ctx.user.id);
    refresh();
    return { ok: true, count: r.charges, cents: r.cents };
  } catch (e) {
    return fail(e);
  }
}
