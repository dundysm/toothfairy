"use server";

import { and, count, eq, ne, sql } from "drizzle-orm";
import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { schema as s } from "@/db";
import { parseMoney } from "@/lib/money";
import { audit, requirePermission, type Ctx } from "@/lib/session";

export type InsState = { ok: boolean; error?: string; id?: number } | null;

const CATEGORIES = s.codeCategory.enumValues.filter((c) => c !== "condition");

function fail(e: unknown): InsState {
  unstable_rethrow(e);
  if (e instanceof z.ZodError) return { ok: false, error: e.issues[0].message };
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

const optText = z
  .string()
  .trim()
  .max(120)
  .transform((v) => v || null)
  .nullish();

/** "1,500" -> 150000; "" -> null (no limit) */
function optMoney(label: string) {
  return z
    .string()
    .trim()
    .optional()
    .transform((v, c) => {
      if (!v) return null;
      const cents = parseMoney(v);
      if (cents == null) {
        c.addIssue({ code: "custom", message: `${label}: enter an amount like 1500 or 1500.00` });
        return z.NEVER;
      }
      return cents;
    });
}

async function ownPatient(ctx: Ctx, patientId: number) {
  const [p] = await ctx.db.select().from(s.patients).where(and(eq(s.patients.practiceId, ctx.practiceId), eq(s.patients.id, patientId)));
  if (!p) throw new Error("Patient not found");
  return p;
}

// ---------------------------------------------------------------- plans (employer group plans)

/** Create or update an insurance plan. Carrier is found by name or created. */
export async function savePlan(_prev: InsState, form: FormData): Promise<InsState> {
  try {
    const ctx = await requirePermission("insurance.edit");
    const f = Object.fromEntries(form);
    const base = z
      .object({
        planId: z.union([z.coerce.number().int().positive(), z.literal("")]).optional(),
        carrierName: z.string().trim().min(2, "Carrier name is required").max(120),
        payerId: optText,
        planName: optText,
        employer: optText,
        groupNumber: optText,
        annualMax: optMoney("Annual max"),
        deductible: optMoney("Deductible"),
        feeScheduleId: z.union([z.coerce.number().int().positive(), z.literal("")]).optional(),
      })
      .parse(f);
    const coverage: Record<string, number> = {};
    for (const c of CATEGORIES) {
      const raw = String(f[`cov_${c}`] ?? "").trim();
      if (raw === "") continue;
      const pct = Number(raw);
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) throw new Error(`Coverage for ${c.replace("_", " ")} must be 0–100`);
      coverage[c] = Math.round(pct);
    }
    const deductibleExempt = CATEGORIES.filter((c) => f[`exempt_${c}`] === "on");
    const feeScheduleId = base.feeScheduleId ? base.feeScheduleId : null;
    if (feeScheduleId) {
      const [fs] = await ctx.db.select({ id: s.feeSchedules.id }).from(s.feeSchedules).where(and(eq(s.feeSchedules.practiceId, ctx.practiceId), eq(s.feeSchedules.id, feeScheduleId)));
      if (!fs) throw new Error("Fee schedule not found");
    }

    const planId = await ctx.db.transaction(async (tx) => {
      let [carrier] = await tx.select().from(s.carriers).where(and(eq(s.carriers.practiceId, ctx.practiceId), sql`lower(${s.carriers.name}) = lower(${base.carrierName})`));
      if (!carrier) [carrier] = await tx.insert(s.carriers).values({ practiceId: ctx.practiceId, name: base.carrierName, payerId: base.payerId ?? null }).returning();
      else if (base.payerId && base.payerId !== carrier.payerId) await tx.update(s.carriers).set({ payerId: base.payerId }).where(eq(s.carriers.id, carrier.id));
      const values = {
        carrierId: carrier.id,
        planName: base.planName ?? null,
        employer: base.employer ?? null,
        groupNumber: base.groupNumber ?? null,
        annualMaxCents: base.annualMax,
        deductibleCents: base.deductible,
        feeScheduleId,
        coverage,
        deductibleExempt,
      };
      if (base.planId) {
        const res = await tx
          .update(s.insurancePlans)
          .set(values)
          .where(and(eq(s.insurancePlans.practiceId, ctx.practiceId), eq(s.insurancePlans.id, base.planId)))
          .returning({ id: s.insurancePlans.id });
        if (!res.length) throw new Error("Plan not found");
        return res[0].id;
      }
      const [p] = await tx.insert(s.insurancePlans).values({ ...values, practiceId: ctx.practiceId }).returning({ id: s.insurancePlans.id });
      return p.id;
    });
    await audit(ctx, base.planId ? "update" : "create", "insurance_plan", planId, { carrier: base.carrierName });
    refresh();
    return { ok: true, id: planId };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- patient coverage

const coverageInput = z.object({
  coverageId: z.union([z.coerce.number().int().positive(), z.literal("")]).optional(),
  patientId: z.coerce.number().int().positive(),
  planId: z.coerce.number().int().positive({ message: "Pick a plan" }),
  ordinal: z.coerce.number().int().min(1).max(2),
  relationship: z.enum(["self", "spouse", "child", "other"]),
  subscriberPatientId: z.coerce.number().int().positive(),
  memberId: optText,
  priorUsed: optMoney("Benefits used elsewhere"),
  priorDeductibleMet: optMoney("Deductible met elsewhere"),
});

export async function saveCoverage(_prev: InsState, form: FormData): Promise<InsState> {
  try {
    const ctx = await requirePermission("insurance.edit");
    const c = coverageInput.parse(Object.fromEntries(form));
    const patient = await ownPatient(ctx, c.patientId);
    const subscriber = await ownPatient(ctx, c.subscriberPatientId);
    if (c.relationship === "self" && subscriber.id !== patient.id) throw new Error("Relationship is 'self' but the subscriber is someone else");
    if (c.relationship !== "self" && subscriber.id === patient.id) throw new Error("Pick who holds the policy, or set relationship to 'self'");
    const [plan] = await ctx.db.select({ id: s.insurancePlans.id }).from(s.insurancePlans).where(and(eq(s.insurancePlans.practiceId, ctx.practiceId), eq(s.insurancePlans.id, c.planId)));
    if (!plan) throw new Error("Plan not found");

    // one primary and one secondary per patient
    const [{ n }] = await ctx.db
      .select({ n: count() })
      .from(s.patientInsurance)
      .where(
        and(
          eq(s.patientInsurance.practiceId, ctx.practiceId),
          eq(s.patientInsurance.patientId, patient.id),
          eq(s.patientInsurance.ordinal, c.ordinal),
          c.coverageId ? ne(s.patientInsurance.id, c.coverageId) : undefined,
        ),
      );
    if (n > 0) throw new Error(`${patient.firstName} already has ${c.ordinal === 1 ? "primary" : "secondary"} coverage. Edit or remove it first.`);

    const year = Number(ctx.today.slice(0, 4));
    const values = {
      planId: plan.id,
      ordinal: c.ordinal,
      relationship: c.relationship,
      subscriberPatientId: subscriber.id,
      subscriberMemberId: c.memberId ?? null,
      priorUsedCents: c.priorUsed ?? 0,
      priorDeductibleMetCents: c.priorDeductibleMet ?? 0,
      priorYear: c.priorUsed || c.priorDeductibleMet ? year : null,
    };
    let rowId: number;
    if (c.coverageId) {
      const res = await ctx.db
        .update(s.patientInsurance)
        .set(values)
        .where(and(eq(s.patientInsurance.practiceId, ctx.practiceId), eq(s.patientInsurance.id, c.coverageId), eq(s.patientInsurance.patientId, patient.id)))
        .returning({ id: s.patientInsurance.id });
      if (!res.length) throw new Error("Coverage not found");
      rowId = res[0].id;
    } else {
      const [row] = await ctx.db.insert(s.patientInsurance).values({ ...values, practiceId: ctx.practiceId, patientId: patient.id }).returning({ id: s.patientInsurance.id });
      rowId = row.id;
    }
    await audit(ctx, c.coverageId ? "update" : "create", "patient_insurance", rowId, { patientId: patient.id, planId: plan.id, ordinal: c.ordinal });
    refresh();
    return { ok: true, id: rowId };
  } catch (e) {
    return fail(e);
  }
}

export async function removeCoverage(coverageId: number): Promise<InsState> {
  try {
    const ctx = await requirePermission("insurance.edit");
    const cid = z.coerce.number().int().positive().parse(coverageId);
    const [row] = await ctx.db.select().from(s.patientInsurance).where(and(eq(s.patientInsurance.practiceId, ctx.practiceId), eq(s.patientInsurance.id, cid)));
    if (!row) throw new Error("Coverage not found");
    await ctx.db.delete(s.patientInsurance).where(eq(s.patientInsurance.id, row.id));
    // if primary was removed, promote secondary
    if (row.ordinal === 1) {
      await ctx.db
        .update(s.patientInsurance)
        .set({ ordinal: 1 })
        .where(and(eq(s.patientInsurance.patientId, row.patientId), eq(s.patientInsurance.ordinal, 2)));
    }
    await audit(ctx, "delete", "patient_insurance", row.id, row);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
