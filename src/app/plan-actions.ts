"use server";

import { and, eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { schema as s } from "@/db";
import { audit, requirePermission, type Ctx } from "@/lib/session";
import { getPlans } from "@/server/plans";

export type PlanResult = { ok: true; id?: number } | { ok: false; error: string };

const id = z.coerce.number().int().positive();

function fail(e: unknown): PlanResult {
  unstable_rethrow(e);
  if (e instanceof z.ZodError) return { ok: false, error: e.issues[0].message };
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

async function ownPlan(ctx: Ctx, planId: number) {
  const [p] = await ctx.db
    .select()
    .from(s.treatmentPlans)
    .where(and(eq(s.treatmentPlans.practiceId, ctx.practiceId), eq(s.treatmentPlans.id, planId)));
  if (!p) throw new Error("Treatment plan not found");
  return p;
}

export async function createPlan(patientId: number, name?: string): Promise<PlanResult> {
  try {
    const ctx = await requirePermission("plans.edit");
    const pid = id.parse(patientId);
    const [pt] = await ctx.db.select({ id: s.patients.id }).from(s.patients).where(and(eq(s.patients.practiceId, ctx.practiceId), eq(s.patients.id, pid)));
    if (!pt) throw new Error("Patient not found");
    const [plan] = await ctx.db
      .insert(s.treatmentPlans)
      .values({ practiceId: ctx.practiceId, patientId: pid, name: z.string().trim().min(1).max(80).catch("Treatment plan").parse(name ?? "Treatment plan") })
      .returning();
    await audit(ctx, "create", "treatment_plan", plan.id, { patientId: pid });
    refresh();
    return { ok: true, id: plan.id };
  } catch (e) {
    return fail(e);
  }
}

export async function updatePlan(input: { planId: number; name: string; notes: string }): Promise<PlanResult> {
  try {
    const ctx = await requirePermission("plans.edit");
    const plan = await ownPlan(ctx, id.parse(input.planId));
    if (plan.status === "accepted") throw new Error("This plan was signed. Reopen it before changing it.");
    const name = z.string().trim().min(1, "Give the plan a name").max(80).parse(input.name);
    const notes = z.string().trim().max(2000).parse(input.notes ?? "") || null;
    await ctx.db.update(s.treatmentPlans).set({ name, notes }).where(eq(s.treatmentPlans.id, plan.id));
    await audit(ctx, "update", "treatment_plan", plan.id, { name });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Move a planned procedure to another plan and/or phase. */
export async function moveToPlan(input: { entryId: number; planId: number; phase: number }): Promise<PlanResult> {
  try {
    const ctx = await requirePermission("plans.edit");
    const entryId = id.parse(input.entryId);
    const phase = z.coerce.number().int().min(1).max(9).parse(input.phase);
    const plan = await ownPlan(ctx, id.parse(input.planId));
    const [entry] = await ctx.db
      .select()
      .from(s.chartEntries)
      .where(and(eq(s.chartEntries.practiceId, ctx.practiceId), eq(s.chartEntries.id, entryId)));
    if (!entry) throw new Error("Procedure not found");
    if (entry.patientId !== plan.patientId) throw new Error("That plan belongs to a different patient");
    if (entry.status !== "planned") throw new Error("Only planned procedures can be moved");
    const from = entry.treatmentPlanId ? await ownPlan(ctx, entry.treatmentPlanId) : null;
    if (from?.status === "accepted" && from.id !== plan.id) throw new Error("That procedure is in a signed plan. Reopen it first.");
    if (plan.status === "accepted" && from?.id !== plan.id) throw new Error("The destination plan is signed. Reopen it first.");
    await ctx.db.update(s.chartEntries).set({ treatmentPlanId: plan.id, phase }).where(eq(s.chartEntries.id, entry.id));
    await audit(ctx, "move", "chart_entry", entry.id, { planId: plan.id, phase });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function setPlanStatus(planId: number, status: "proposed" | "rejected"): Promise<PlanResult> {
  try {
    const ctx = await requirePermission("plans.edit");
    const plan = await ownPlan(ctx, id.parse(planId));
    const st = z.enum(["proposed", "rejected"]).parse(status);
    if (plan.status === "completed") throw new Error("Completed plans can't change status");
    // reopening a signed plan clears the signature: the patient must sign the new version
    await ctx.db
      .update(s.treatmentPlans)
      .set({
        status: st,
        decidedAt: st === "rejected" ? new Date() : null,
        signedName: null,
        signature: null,
        acceptedEstimate: null,
        witnessUserId: st === "rejected" ? ctx.user.id : null,
      })
      .where(eq(s.treatmentPlans.id, plan.id));
    await audit(ctx, st === "rejected" ? "reject" : "reopen", "treatment_plan", plan.id, { from: plan.status });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

const MAX_SIGNATURE_BYTES = 250_000;

/** Case acceptance: patient (or guardian) signs; we store the signature and the estimate they saw. */
export async function acceptPlan(input: { planId: number; signedName: string; signature: string }): Promise<PlanResult> {
  try {
    const ctx = await requirePermission("plans.edit");
    const plan = await ownPlan(ctx, id.parse(input.planId));
    if (plan.status !== "proposed") throw new Error(`This plan is ${plan.status}.`);
    const signedName = z.string().trim().min(2, "Type the signer's name").max(120).parse(input.signedName);
    const signature = z
      .string()
      .startsWith("data:image/png;base64,", "Signature missing")
      .max(MAX_SIGNATURE_BYTES, "Signature image too large")
      .parse(input.signature);

    const current = (await getPlans(ctx, plan.patientId)).find((p) => p.id === plan.id);
    if (!current || !current.estimate.lines.length) throw new Error("This plan has no open procedures to accept.");
    const t = current.estimate.totals;
    await ctx.db
      .update(s.treatmentPlans)
      .set({
        status: "accepted",
        decidedAt: new Date(),
        signedName,
        signature,
        acceptedEstimate: { feeCents: t.feeCents, insuranceCents: t.insuranceCents, patientCents: t.patientCents },
        witnessUserId: ctx.user.id,
      })
      .where(eq(s.treatmentPlans.id, plan.id));
    await audit(ctx, "accept", "treatment_plan", plan.id, { signedName, patientCents: t.patientCents });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
