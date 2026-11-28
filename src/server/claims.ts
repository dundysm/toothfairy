import "server-only";
import { and, asc, desc, eq, inArray, notInArray, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { schema as s } from "@/db";
import type { Ctx } from "@/lib/session";
import type { ClaimData, Person } from "@/lib/claim-data";
import { checkClaim, type ClaimIssue } from "@/lib/claim-check";
import { correctionOptions } from "@/lib/claim-correction";
import { addableEntryIds, replacementOf, standingPosting } from "@/db/claim-corrections";

/*
 * Claim reads. Everything tenant-scoped through ctx.
 */

/** Completed, billable procedures not on any live primary claim. */
export async function getUnbilled(ctx: Ctx, patientId?: number) {
  const billed = ctx.db
    .select({ id: s.claimLines.chartEntryId })
    .from(s.claimLines)
    .innerJoin(s.claims, eq(s.claims.id, s.claimLines.claimId))
    .where(and(eq(s.claims.practiceId, ctx.practiceId), eq(s.claims.kind, "claim"), eq(s.claims.ordinal, 1), sql`${s.claims.status} not in ('void','replaced')`));
  return ctx.db
    .select({
      id: s.chartEntries.id,
      patientId: s.chartEntries.patientId,
      patientName: sql<string>`${s.patients.firstName} || ' ' || ${s.patients.lastName}`,
      code: s.procedureCodes.code,
      description: s.procedureCodes.description,
      tooth: s.chartEntries.tooth,
      surfaces: s.chartEntries.surfaces,
      area: s.chartEntries.area,
      completedOn: s.chartEntries.completedOn,
      feeCents: s.chartEntries.feeCents,
      insEstimateCents: s.chartEntries.insEstimateCents,
      providerAbbr: s.providers.abbr,
      hasCoverage: sql<boolean>`exists (select 1 from patient_insurance pi where pi.patient_id = ${s.chartEntries.patientId} and pi.ordinal = 1)`,
    })
    .from(s.chartEntries)
    .innerJoin(s.procedureCodes, eq(s.procedureCodes.id, s.chartEntries.procedureCodeId))
    .innerJoin(s.patients, eq(s.patients.id, s.chartEntries.patientId))
    .leftJoin(s.providers, eq(s.providers.id, s.chartEntries.providerId))
    .where(
      and(
        eq(s.chartEntries.practiceId, ctx.practiceId),
        eq(s.chartEntries.status, "completed"),
        sql`${s.chartEntries.feeCents} > 0`,
        sql`${s.procedureCodes.category} <> 'condition'`,
        notInArray(s.chartEntries.id, billed),
        patientId ? eq(s.chartEntries.patientId, patientId) : undefined,
      ),
    )
    .orderBy(desc(s.chartEntries.completedOn), asc(s.chartEntries.id));
}

export type UnbilledRow = Awaited<ReturnType<typeof getUnbilled>>[number];

const claimTotals = {
  feeCents: sql<number>`(select coalesce(sum(fee_cents),0)::int from claim_lines cl where cl.claim_id = ${s.claims.id})`,
  expectedCents: sql<number>`(select coalesce(sum(expected_cents),0)::int from claim_lines cl where cl.claim_id = ${s.claims.id})`,
  paidCents: sql<number>`(select coalesce(sum(paid_cents),0)::int from claim_lines cl where cl.claim_id = ${s.claims.id})`,
  approvedCents: sql<number>`(select coalesce(sum(approved_cents),0)::int from claim_lines cl where cl.claim_id = ${s.claims.id})`,
  serviceDate: sql<string | null>`(select min(service_date)::text from claim_lines cl where cl.claim_id = ${s.claims.id})`,
  lineCount: sql<number>`(select count(*)::int from claim_lines cl where cl.claim_id = ${s.claims.id})`,
};

/** Claim list for the practice (or one patient). */
export async function listClaims(ctx: Ctx, f: { patientId?: number; status?: string[]; kind?: "claim" | "predetermination" } = {}) {
  const where: (SQL | undefined)[] = [eq(s.claims.practiceId, ctx.practiceId)];
  if (f.patientId) where.push(eq(s.claims.patientId, f.patientId));
  if (f.status?.length) where.push(inArray(s.claims.status, f.status as (typeof s.claimStatus.enumValues)[number][]));
  if (f.kind) where.push(eq(s.claims.kind, f.kind));
  return ctx.db
    .select({
      id: s.claims.id,
      kind: s.claims.kind,
      status: s.claims.status,
      ordinal: s.claims.ordinal,
      patientId: s.claims.patientId,
      patientName: sql<string>`${s.patients.firstName} || ' ' || ${s.patients.lastName}`,
      carrier: s.carriers.name,
      sendMethod: s.claims.sendMethod,
      sentAt: s.claims.sentAt,
      paidOn: s.claims.paidOn,
      createdAt: s.claims.createdAt,
      replacesClaimId: s.claims.replacesClaimId,
      resentAt: s.claims.resentAt,
      daysOut: sql<number | null>`case when ${s.claims.sentAt} is null then null else (current_date - ${s.claims.sentAt}::date) end`,
      ...claimTotals,
    })
    .from(s.claims)
    .innerJoin(s.patients, eq(s.patients.id, s.claims.patientId))
    .innerJoin(s.carriers, eq(s.carriers.id, s.claims.carrierId))
    .where(and(...where))
    .orderBy(desc(s.claims.createdAt));
}

export type ClaimListRow = Awaited<ReturnType<typeof listClaims>>[number];

/** Insurance A/R: money we expect from payers on claims that are out, bucketed by days since sent. */
export function insuranceAging(rows: ClaimListRow[]) {
  const out = { d0_30: 0, d31_60: 0, d61_90: 0, over90: 0, total: 0, count: 0 };
  for (const r of rows) {
    if (r.kind !== "claim" || !["sent", "accepted"].includes(r.status)) continue;
    const d = r.daysOut ?? 0;
    const v = r.expectedCents;
    if (d <= 30) out.d0_30 += v;
    else if (d <= 60) out.d31_60 += v;
    else if (d <= 90) out.d61_90 += v;
    else out.over90 += v;
    out.total += v;
    out.count++;
  }
  return out;
}

function toPerson(p: typeof s.patients.$inferSelect): Person {
  return { firstName: p.firstName, lastName: p.lastName, birthDate: p.birthDate, sex: p.sex, address1: p.address1, city: p.city, state: p.state, zip: p.zip };
}

/** Full claim with lines, people, payer, payments, and the ClaimData shape for checking/printing/837D. */
export async function getClaim(ctx: Ctx, claimId: number) {
  const [row] = await ctx.db
    .select({ claim: s.claims, carrier: s.carriers, plan: s.insurancePlans, coverage: s.patientInsurance, patient: s.patients, provider: s.providers })
    .from(s.claims)
    .innerJoin(s.carriers, eq(s.carriers.id, s.claims.carrierId))
    .innerJoin(s.insurancePlans, eq(s.insurancePlans.id, s.claims.planId))
    .innerJoin(s.patients, eq(s.patients.id, s.claims.patientId))
    .leftJoin(s.patientInsurance, eq(s.patientInsurance.id, s.claims.patientInsuranceId))
    .leftJoin(s.providers, eq(s.providers.id, s.claims.providerId))
    .where(and(eq(s.claims.practiceId, ctx.practiceId), eq(s.claims.id, claimId)));
  if (!row) return null;

  const lines = await ctx.db
    .select({ line: s.claimLines, treatmentArea: s.procedureCodes.treatmentArea, category: s.procedureCodes.category })
    .from(s.claimLines)
    .innerJoin(s.procedureCodes, eq(s.procedureCodes.id, s.claimLines.procedureCodeId))
    .where(eq(s.claimLines.claimId, claimId))
    .orderBy(asc(s.claimLines.id));

  const subscriberId = row.coverage?.subscriberPatientId ?? row.patient.id;
  const [subscriber] = subscriberId === row.patient.id ? [row.patient] : await ctx.db.select().from(s.patients).where(eq(s.patients.id, subscriberId));

  // secondary: what primary paid, and who primary is
  let otherCoverage: ClaimData["otherCoverage"] = null;
  let primaryClaim: { id: number; status: string } | null = null;
  if (row.claim.primaryClaimId) {
    const pc = alias(s.claims, "pc");
    const [prim] = await ctx.db
      .select({ claim: pc, carrier: s.carriers, plan: s.insurancePlans, coverage: s.patientInsurance })
      .from(pc)
      .innerJoin(s.carriers, eq(s.carriers.id, pc.carrierId))
      .innerJoin(s.insurancePlans, eq(s.insurancePlans.id, pc.planId))
      .leftJoin(s.patientInsurance, eq(s.patientInsurance.id, pc.patientInsuranceId))
      .where(eq(pc.id, row.claim.primaryClaimId));
    if (prim) {
      primaryClaim = { id: prim.claim.id, status: prim.claim.status };
      const psubId = prim.coverage?.subscriberPatientId ?? row.patient.id;
      const [psub] = psubId === row.patient.id ? [row.patient] : await ctx.db.select().from(s.patients).where(eq(s.patients.id, psubId));
      otherCoverage = {
        payerName: prim.carrier.name,
        payerId: prim.carrier.payerId,
        memberId: prim.coverage?.subscriberMemberId ?? null,
        groupNumber: prim.plan.groupNumber,
        relationship: prim.coverage?.relationship ?? "self",
        subscriber: toPerson(psub),
        paidCents: lines.reduce((a, l) => a + (l.line.priorPaidCents ?? 0), 0),
      };
    }
  }

  const data: ClaimData = {
    id: row.claim.id,
    kind: row.claim.kind,
    ordinal: row.claim.ordinal === 2 ? 2 : 1,
    frequency: row.claim.replacesClaimId ? "7" : "1",
    originalPayerClaimNumber: row.claim.replacesClaimId ? row.claim.replacesPayerClaimNumber : null,
    remarks: row.claim.note,
    practice: {
      name: ctx.practice.name,
      billingName: ctx.practice.billingName,
      taxId: ctx.practice.taxId,
      npi: ctx.practice.npi,
      address1: ctx.practice.address1,
      city: ctx.practice.city,
      state: ctx.practice.state,
      zip: ctx.practice.zip,
      phone: ctx.practice.phone,
      submitterId: ctx.practice.submitterId,
    },
    provider: row.provider ? { firstName: row.provider.firstName, lastName: row.provider.lastName, npi: row.provider.npi } : null,
    payer: { name: row.carrier.name, payerId: row.carrier.payerId, address: row.carrier.address },
    groupNumber: row.plan.groupNumber,
    employer: row.plan.employer,
    memberId: row.coverage?.subscriberMemberId ?? null,
    relationship: row.coverage?.relationship ?? "self",
    subscriber: toPerson(subscriber),
    patient: { ...toPerson(row.patient), chartNo: row.patient.chartNo },
    otherCoverage,
    lines: lines.map((l, i) => ({
      lineNo: i + 1,
      lineId: l.line.id,
      code: l.line.code,
      description: l.line.description,
      treatmentArea: l.treatmentArea,
      tooth: l.line.tooth,
      surfaces: l.line.surfaces,
      area: l.line.area,
      serviceDate: l.line.serviceDate,
      feeCents: l.line.feeCents,
      priorPaidCents: l.line.priorPaidCents,
    })),
  };

  const payments = await ctx.db
    .select({ id: s.ledgerEntries.id, kind: s.ledgerEntries.kind, amountCents: s.ledgerEntries.amountCents, postedOn: s.ledgerEntries.postedOn, description: s.ledgerEntries.description, reversesId: s.ledgerEntries.reversesId })
    .from(s.ledgerEntries)
    .where(and(eq(s.ledgerEntries.practiceId, ctx.practiceId), eq(s.ledgerEntries.claimId, claimId)))
    .orderBy(asc(s.ledgerEntries.id));

  const [secondary] = await ctx.db
    .select({ id: s.claims.id, status: s.claims.status })
    .from(s.claims)
    .where(and(eq(s.claims.primaryClaimId, claimId), sql`${s.claims.status} <> 'void'`));
  const [hasSecondaryCoverage] = await ctx.db
    .select({ id: s.patientInsurance.id })
    .from(s.patientInsurance)
    .where(and(eq(s.patientInsurance.patientId, row.patient.id), eq(s.patientInsurance.ordinal, 2)));

  const issues: ClaimIssue[] = checkClaim(data, { electronic: row.claim.sendMethod !== "paper" });

  // corrections: the claim this one replaces, and the one that replaces it
  let original: { id: number; status: string; payerClaimNumber: string | null; recoupedOn: string | null; paidCents: number; writeoffCents: number } | null = null;
  if (row.claim.replacesClaimId) {
    const [o] = await ctx.db.select().from(s.claims).where(and(eq(s.claims.practiceId, ctx.practiceId), eq(s.claims.id, row.claim.replacesClaimId)));
    if (o) {
      const st = await standingPosting(ctx.db, o.id);
      original = { id: o.id, status: o.status, payerClaimNumber: o.payerClaimNumber, recoupedOn: o.recoupedOn, paidCents: st.paidCents, writeoffCents: st.writeoffCents };
    }
  }
  const replacedBy = await replacementOf(ctx.db, row.claim.id);
  const standing = row.claim.status === "replaced" && !row.claim.recoupedOn ? await standingPosting(ctx.db, row.claim.id) : null;
  const addable =
    row.claim.status === "draft" && row.claim.kind === "claim" && row.claim.ordinal === 1
      ? await (async () => {
          const ids = await addableEntryIds(ctx.db, ctx.practiceId, row.claim);
          if (!ids.length) return [];
          return ctx.db
            .select({ id: s.chartEntries.id, code: s.procedureCodes.code, description: s.procedureCodes.description, tooth: s.chartEntries.tooth, surfaces: s.chartEntries.surfaces, area: s.chartEntries.area, completedOn: s.chartEntries.completedOn, feeCents: s.chartEntries.feeCents })
            .from(s.chartEntries)
            .innerJoin(s.procedureCodes, eq(s.procedureCodes.id, s.chartEntries.procedureCodeId))
            .where(inArray(s.chartEntries.id, ids))
            .orderBy(desc(s.chartEntries.completedOn), asc(s.chartEntries.id));
        })()
      : [];

  return {
    claim: row.claim,
    carrier: row.carrier,
    plan: row.plan,
    patient: row.patient,
    provider: row.provider,
    lines: lines.map((l) => ({ ...l.line, treatmentArea: l.treatmentArea, category: l.category })),
    data,
    issues,
    payments,
    primaryClaim,
    secondaryClaim: secondary ?? null,
    original,
    replacedBy,
    /** a replaced claim's payment the payer hasn't taken back yet */
    takeBack: standing && standing.paidCents + standing.writeoffCents > 0 ? standing : null,
    addable,
    options: { ...correctionOptions(row.claim), correct: correctionOptions(row.claim).correct && !replacedBy && !secondary },
    canCreateSecondary: row.claim.kind === "claim" && row.claim.ordinal === 1 && ["paid", "denied"].includes(row.claim.status) && !secondary && !!hasSecondaryCoverage,
  };
}

export type ClaimDetail = NonNullable<Awaited<ReturnType<typeof getClaim>>>;
