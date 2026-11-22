import "server-only";
import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { schema as s } from "@/db";
import type { Ctx } from "@/lib/session";
import { localISODate } from "@/lib/dates";
import { estimate, type CoverageInput, type EstimateResult, type LineInput } from "@/lib/estimate";

/*
 * Coverage + treatment plans. Everything here is tenant-scoped through ctx.
 * Benefit year = calendar year (most US dental plans).
 */

export type CoverageRow = Awaited<ReturnType<typeof getCoverage>>[number];

/** A patient's coverage rows with plan + carrier details, primary first. */
export async function getCoverage(ctx: Ctx, patientId: number) {
  return ctx.db
    .select({
      id: s.patientInsurance.id,
      ordinal: s.patientInsurance.ordinal,
      relationship: s.patientInsurance.relationship,
      memberId: s.patientInsurance.subscriberMemberId,
      subscriberPatientId: s.patientInsurance.subscriberPatientId,
      subscriberName: sql<string | null>`(select first_name || ' ' || last_name from patients sp where sp.id = ${s.patientInsurance.subscriberPatientId})`,
      priorUsedCents: s.patientInsurance.priorUsedCents,
      priorDeductibleMetCents: s.patientInsurance.priorDeductibleMetCents,
      priorYear: s.patientInsurance.priorYear,
      planId: s.insurancePlans.id,
      carrierId: s.carriers.id,
      carrier: s.carriers.name,
      payerId: s.carriers.payerId,
      planName: s.insurancePlans.planName,
      employer: s.insurancePlans.employer,
      groupNumber: s.insurancePlans.groupNumber,
      annualMaxCents: s.insurancePlans.annualMaxCents,
      deductibleCents: s.insurancePlans.deductibleCents,
      coverage: s.insurancePlans.coverage,
      deductibleExempt: s.insurancePlans.deductibleExempt,
      feeScheduleId: s.insurancePlans.feeScheduleId,
    })
    .from(s.patientInsurance)
    .innerJoin(s.insurancePlans, eq(s.insurancePlans.id, s.patientInsurance.planId))
    .innerJoin(s.carriers, eq(s.carriers.id, s.insurancePlans.carrierId))
    .where(and(eq(s.patientInsurance.practiceId, ctx.practiceId), eq(s.patientInsurance.patientId, patientId)))
    .orderBy(asc(s.patientInsurance.ordinal));
}

/** What this office has used this benefit year: snapshot estimates on procedures completed this year. */
async function usedThisYear(ctx: Ctx, patientId: number, year: number) {
  const [r] = await ctx.db
    .select({
      used: sql<number>`coalesce(sum(${s.chartEntries.insEstimateCents}), 0)::int`,
      ded: sql<number>`coalesce(sum(${s.chartEntries.dedAppliedCents}), 0)::int`,
    })
    .from(s.chartEntries)
    .where(
      and(
        eq(s.chartEntries.practiceId, ctx.practiceId),
        eq(s.chartEntries.patientId, patientId),
        eq(s.chartEntries.status, "completed"),
        gte(s.chartEntries.completedOn, `${year}-01-01`),
        lte(s.chartEntries.completedOn, `${year}-12-31`),
      ),
    );
  return r;
}

async function feeMap(ctx: Ctx, feeScheduleId: number | null) {
  if (!feeScheduleId) return undefined;
  const rows = await ctx.db.select().from(s.fees).where(eq(s.fees.feeScheduleId, feeScheduleId));
  return Object.fromEntries(rows.map((r) => [r.procedureCodeId, r.amountCents]));
}

export type BenefitSummary = {
  label: string;
  ordinal: number;
  annualMaxCents: number | null;
  usedCents: number;
  remainingCents: number | null;
  deductibleCents: number | null;
  deductibleMetCents: number;
};

/** Coverage turned into estimate-engine inputs, plus a human summary of benefits left this year. */
export async function getCoverageInputs(ctx: Ctx, patientId: number) {
  const year = Number(ctx.today.slice(0, 4));
  const rows = await getCoverage(ctx, patientId);
  const office = await usedThisYear(ctx, patientId, year);
  const build = async (row: CoverageRow | undefined, isPrimary: boolean) => {
    if (!row) return { input: null, summary: null };
    const prior = row.priorYear === year;
    // office usage is attributed to primary until claims track each payer separately
    const usedCents = (prior ? row.priorUsedCents : 0) + (isPrimary ? office.used : 0);
    const deductibleMetCents = (prior ? row.priorDeductibleMetCents : 0) + (isPrimary ? office.ded : 0);
    const label = `${row.carrier}${row.planName ? ` ${row.planName}` : ""}`;
    const input: CoverageInput = {
      label,
      coverage: row.coverage,
      deductibleExempt: row.deductibleExempt,
      deductibleCents: row.deductibleCents,
      annualMaxCents: row.annualMaxCents,
      usedCents,
      deductibleMetCents,
      allowedFees: isPrimary ? await feeMap(ctx, row.feeScheduleId) : undefined,
    };
    const summary: BenefitSummary = {
      label,
      ordinal: row.ordinal,
      annualMaxCents: row.annualMaxCents,
      usedCents,
      remainingCents: row.annualMaxCents == null ? null : Math.max(0, row.annualMaxCents - usedCents),
      deductibleCents: row.deductibleCents,
      deductibleMetCents: Math.min(deductibleMetCents, row.deductibleCents ?? 0),
    };
    return { input, summary };
  };
  const primary = await build(rows.find((r) => r.ordinal === 1), true);
  const secondary = await build(rows.find((r) => r.ordinal === 2), false);
  return {
    primary: primary.input,
    secondary: secondary.input,
    summaries: [primary.summary, secondary.summary].filter((x): x is BenefitSummary => !!x),
  };
}

/** Estimate a set of chart entries (by id) for a patient — used to snapshot at completion. */
export async function estimateEntries(ctx: Ctx, patientId: number, entryIds: number[]) {
  if (!entryIds.length) return new Map<number, { ins: number; ded: number }>();
  const rows = await ctx.db
    .select({ id: s.chartEntries.id, procedureCodeId: s.chartEntries.procedureCodeId, feeCents: s.chartEntries.feeCents, category: s.procedureCodes.category })
    .from(s.chartEntries)
    .innerJoin(s.procedureCodes, eq(s.procedureCodes.id, s.chartEntries.procedureCodeId))
    .where(and(eq(s.chartEntries.practiceId, ctx.practiceId), eq(s.chartEntries.patientId, patientId), inArray(s.chartEntries.id, entryIds)))
    .orderBy(asc(s.chartEntries.phase), asc(s.chartEntries.id));
  const cov = await getCoverageInputs(ctx, patientId);
  const r = estimate(rows, cov.primary, cov.secondary);
  return new Map(r.lines.map((l) => [l.id, { ins: l.insuranceCents, ded: l.deductibleCents }]));
}

// ---------------------------------------------------------------- treatment plans

export type PlanLine = {
  id: number;
  tooth: string | null;
  surfaces: string | null;
  area: string | null;
  status: string;
  phase: number;
  feeCents: number;
  procedureCodeId: number;
  code: string;
  description: string;
  category: string;
  providerAbbr: string | null;
  completedOn: string | null;
};

export type PlanWithEstimate = {
  id: number;
  name: string;
  status: "proposed" | "accepted" | "rejected" | "completed";
  notes: string | null;
  createdAt: string;
  createdOn: string; // practice-local date
  decidedAt: string | null;
  decidedOn: string | null;
  signedName: string | null;
  signature: string | null;
  acceptedEstimate: { feeCents: number; insuranceCents: number; patientCents: number } | null;
  witnessName: string | null;
  lines: PlanLine[];
  estimate: EstimateResult;
};

/**
 * Every plan for a patient with a fresh estimate. Each plan is estimated on its
 * own from today's remaining benefits, so alternates compare side by side.
 * Completed lines stay listed (for the record) but don't consume benefits again.
 */
export async function getPlans(ctx: Ctx, patientId: number): Promise<PlanWithEstimate[]> {
  const plans = await ctx.db
    .select({ plan: s.treatmentPlans, witnessName: s.users.name })
    .from(s.treatmentPlans)
    .leftJoin(s.users, eq(s.users.id, s.treatmentPlans.witnessUserId))
    .where(and(eq(s.treatmentPlans.practiceId, ctx.practiceId), eq(s.treatmentPlans.patientId, patientId)))
    .orderBy(sql`case ${s.treatmentPlans.status} when 'accepted' then 0 when 'proposed' then 1 when 'completed' then 2 else 3 end`, desc(s.treatmentPlans.createdAt));
  if (!plans.length) return [];
  const lines = await ctx.db
    .select({
      id: s.chartEntries.id,
      planId: s.chartEntries.treatmentPlanId,
      tooth: s.chartEntries.tooth,
      surfaces: s.chartEntries.surfaces,
      area: s.chartEntries.area,
      status: s.chartEntries.status,
      phase: s.chartEntries.phase,
      feeCents: s.chartEntries.feeCents,
      completedOn: s.chartEntries.completedOn,
      procedureCodeId: s.chartEntries.procedureCodeId,
      code: s.procedureCodes.code,
      description: s.procedureCodes.description,
      category: s.procedureCodes.category,
      providerAbbr: s.providers.abbr,
    })
    .from(s.chartEntries)
    .innerJoin(s.procedureCodes, eq(s.procedureCodes.id, s.chartEntries.procedureCodeId))
    .leftJoin(s.providers, eq(s.providers.id, s.chartEntries.providerId))
    .where(
      and(
        eq(s.chartEntries.practiceId, ctx.practiceId),
        eq(s.chartEntries.patientId, patientId),
        inArray(
          s.chartEntries.treatmentPlanId,
          plans.map((p) => p.plan.id),
        ),
      ),
    )
    .orderBy(asc(s.chartEntries.phase), asc(s.chartEntries.id));
  const cov = await getCoverageInputs(ctx, patientId);

  return plans.map(({ plan, witnessName }) => {
    const mine = lines.filter((l) => l.planId === plan.id);
    const open: LineInput[] = mine.filter((l) => l.status === "planned");
    return {
      id: plan.id,
      name: plan.name,
      status: plan.status,
      notes: plan.notes,
      createdAt: plan.createdAt.toISOString(),
      createdOn: localISODate(plan.createdAt, ctx.practice.timezone),
      decidedAt: plan.decidedAt?.toISOString() ?? null,
      decidedOn: plan.decidedAt ? localISODate(plan.decidedAt, ctx.practice.timezone) : null,
      signedName: plan.signedName,
      signature: plan.signature,
      acceptedEstimate: plan.acceptedEstimate ?? null,
      witnessName,
      lines: mine.map((l) => {
        const { planId, ...line } = l;
        void planId;
        return line;
      }),
      estimate: estimate(open, cov.primary, cov.secondary),
    };
  });
}

// ---------------------------------------------------------------- insurance setup lists

export function listInsurancePlans(ctx: Ctx) {
  return ctx.db
    .select({
      id: s.insurancePlans.id,
      carrierId: s.carriers.id,
      carrier: s.carriers.name,
      payerId: s.carriers.payerId,
      planName: s.insurancePlans.planName,
      employer: s.insurancePlans.employer,
      groupNumber: s.insurancePlans.groupNumber,
      annualMaxCents: s.insurancePlans.annualMaxCents,
      deductibleCents: s.insurancePlans.deductibleCents,
      coverage: s.insurancePlans.coverage,
      deductibleExempt: s.insurancePlans.deductibleExempt,
      feeScheduleId: s.insurancePlans.feeScheduleId,
      subscribers: sql<number>`(select count(*)::int from patient_insurance pi where pi.plan_id = ${s.insurancePlans.id})`,
    })
    .from(s.insurancePlans)
    .innerJoin(s.carriers, eq(s.carriers.id, s.insurancePlans.carrierId))
    .where(eq(s.insurancePlans.practiceId, ctx.practiceId))
    .orderBy(asc(s.carriers.name), asc(s.insurancePlans.employer));
}

export type InsurancePlanRow = Awaited<ReturnType<typeof listInsurancePlans>>[number];

export function listFeeSchedules(ctx: Ctx) {
  return ctx.db
    .select({ id: s.feeSchedules.id, name: s.feeSchedules.name })
    .from(s.feeSchedules)
    .where(eq(s.feeSchedules.practiceId, ctx.practiceId))
    .orderBy(asc(s.feeSchedules.name));
}
