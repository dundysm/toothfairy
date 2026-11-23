import "server-only";
import { and, asc, desc, eq, gte, ilike, inArray, lte, or, sql } from "drizzle-orm";
import { schema as s } from "@/db";
import type { Ctx } from "@/lib/session";
import { ageAccount } from "@/lib/aging";

// ---------------------------------------------------------------- practice setup

export async function getLocation(ctx: Ctx) {
  const [loc] = await ctx.db.select().from(s.locations).where(eq(s.locations.practiceId, ctx.practiceId)).orderBy(asc(s.locations.id)).limit(1);
  return loc;
}

export function listOperatories(ctx: Ctx) {
  return ctx.db
    .select()
    .from(s.operatories)
    .where(and(eq(s.operatories.practiceId, ctx.practiceId), eq(s.operatories.active, true)))
    .orderBy(asc(s.operatories.sort));
}

export function listProviders(ctx: Ctx) {
  return ctx.db
    .select()
    .from(s.providers)
    .where(and(eq(s.providers.practiceId, ctx.practiceId), eq(s.providers.active, true)))
    .orderBy(asc(s.providers.kind), asc(s.providers.lastName));
}

/** Active procedure codes with the practice's default fee. */
export async function listCodesWithFees(ctx: Ctx) {
  const feeScheduleId = ctx.practice.defaultFeeScheduleId ?? -1;
  return ctx.db
    .select({
      id: s.procedureCodes.id,
      code: s.procedureCodes.code,
      description: s.procedureCodes.description,
      abbr: s.procedureCodes.abbr,
      category: s.procedureCodes.category,
      treatmentArea: s.procedureCodes.treatmentArea,
      defaultMinutes: s.procedureCodes.defaultMinutes,
      feeCents: sql<number>`coalesce(${s.fees.amountCents}, 0)`,
    })
    .from(s.procedureCodes)
    .leftJoin(s.fees, and(eq(s.fees.procedureCodeId, s.procedureCodes.id), eq(s.fees.feeScheduleId, feeScheduleId)))
    .where(and(eq(s.procedureCodes.practiceId, ctx.practiceId), eq(s.procedureCodes.active, true)))
    .orderBy(asc(s.procedureCodes.code));
}

// ---------------------------------------------------------------- patients

export async function searchPatients(ctx: Ctx, q: string, limit = 50) {
  const term = q.trim();
  const base = eq(s.patients.practiceId, ctx.practiceId);
  let where = base;
  if (term) {
    const like = `%${term}%`;
    const digits = term.replace(/\D/g, "");
    const parts = term.split(/[\s,]+/).filter(Boolean);
    const nameMatch =
      parts.length >= 2
        ? or(
            and(ilike(s.patients.firstName, `${parts[0]}%`), ilike(s.patients.lastName, `${parts[1]}%`)),
            and(ilike(s.patients.lastName, `${parts[0]}%`), ilike(s.patients.firstName, `${parts[1]}%`)),
          )
        : or(ilike(s.patients.firstName, like), ilike(s.patients.lastName, like), ilike(s.patients.preferredName, like));
    where = and(
      base,
      or(
        nameMatch,
        eq(s.patients.chartNo, term),
        digits.length >= 4 ? sql`regexp_replace(coalesce(${s.patients.phone}, ''), '\\D', '', 'g') like ${"%" + digits + "%"}` : undefined,
        /^\d{4}-\d{2}-\d{2}$/.test(term) ? eq(s.patients.birthDate, term) : undefined,
      ),
    )!;
  }
  return ctx.db
    .select({
      id: s.patients.id,
      chartNo: s.patients.chartNo,
      firstName: s.patients.firstName,
      lastName: s.patients.lastName,
      preferredName: s.patients.preferredName,
      birthDate: s.patients.birthDate,
      phone: s.patients.phone,
      status: s.patients.status,
      guarantorId: s.patients.guarantorId,
      medicalAlerts: s.patients.medicalAlerts,
    })
    .from(s.patients)
    .where(where)
    .orderBy(asc(s.patients.lastName), asc(s.patients.firstName))
    .limit(limit);
}

export async function getPatient(ctx: Ctx, id: number) {
  const [p] = await ctx.db
    .select()
    .from(s.patients)
    .where(and(eq(s.patients.practiceId, ctx.practiceId), eq(s.patients.id, id)));
  return p ?? null;
}

export function getFamily(ctx: Ctx, guarantorId: number) {
  return ctx.db
    .select()
    .from(s.patients)
    .where(and(eq(s.patients.practiceId, ctx.practiceId), eq(s.patients.guarantorId, guarantorId)))
    .orderBy(asc(s.patients.birthDate));
}

// ---------------------------------------------------------------- ledger

export async function getFamilyLedger(ctx: Ctx, guarantorId: number) {
  const rows = await ctx.db
    .select({
      id: s.ledgerEntries.id,
      kind: s.ledgerEntries.kind,
      amountCents: s.ledgerEntries.amountCents,
      postedOn: s.ledgerEntries.postedOn,
      description: s.ledgerEntries.description,
      method: s.ledgerEntries.method,
      reference: s.ledgerEntries.reference,
      reversesId: s.ledgerEntries.reversesId,
      paymentId: s.ledgerEntries.paymentId,
      claimId: s.ledgerEntries.claimId,
      patientId: s.ledgerEntries.patientId,
      patientFirst: s.patients.firstName,
      providerAbbr: s.providers.abbr,
      createdAt: s.ledgerEntries.createdAt,
    })
    .from(s.ledgerEntries)
    .innerJoin(s.patients, eq(s.patients.id, s.ledgerEntries.patientId))
    .leftJoin(s.providers, eq(s.providers.id, s.ledgerEntries.providerId))
    .where(and(eq(s.ledgerEntries.practiceId, ctx.practiceId), eq(s.ledgerEntries.guarantorId, guarantorId)))
    .orderBy(asc(s.ledgerEntries.postedOn), asc(s.ledgerEntries.id));

  const reversed = new Set(rows.filter((r) => r.reversesId).map((r) => r.reversesId!));
  let running = 0;
  const entries = rows.map((r) => {
    running += r.amountCents;
    return { ...r, balance: running, isReversed: reversed.has(r.id) };
  });
  return { entries, aging: ageAccount(rows, ctx.today) };
}

export async function getGuarantorBalance(ctx: Ctx, guarantorId: number) {
  const [r] = await ctx.db
    .select({ total: sql<number>`coalesce(sum(${s.ledgerEntries.amountCents}), 0)::int` })
    .from(s.ledgerEntries)
    .where(and(eq(s.ledgerEntries.practiceId, ctx.practiceId), eq(s.ledgerEntries.guarantorId, guarantorId)));
  return r.total;
}

// ---------------------------------------------------------------- chart

export function getChart(ctx: Ctx, patientId: number) {
  return ctx.db
    .select({
      id: s.chartEntries.id,
      tooth: s.chartEntries.tooth,
      surfaces: s.chartEntries.surfaces,
      area: s.chartEntries.area,
      status: s.chartEntries.status,
      feeCents: s.chartEntries.feeCents,
      completedOn: s.chartEntries.completedOn,
      note: s.chartEntries.note,
      createdAt: s.chartEntries.createdAt,
      createdOn: sql<string>`(${s.chartEntries.createdAt} at time zone ${ctx.practice.timezone})::date::text`,
      phase: s.chartEntries.phase,
      code: s.procedureCodes.code,
      abbr: s.procedureCodes.abbr,
      description: s.procedureCodes.description,
      category: s.procedureCodes.category,
      providerAbbr: s.providers.abbr,
    })
    .from(s.chartEntries)
    .innerJoin(s.procedureCodes, eq(s.procedureCodes.id, s.chartEntries.procedureCodeId))
    .leftJoin(s.providers, eq(s.providers.id, s.chartEntries.providerId))
    .where(and(eq(s.chartEntries.practiceId, ctx.practiceId), eq(s.chartEntries.patientId, patientId)))
    .orderBy(desc(sql`coalesce(${s.chartEntries.completedOn}, ${s.chartEntries.createdAt}::date)`), desc(s.chartEntries.id));
}

export type ChartRow = Awaited<ReturnType<typeof getChart>>[number];

// ---------------------------------------------------------------- schedule

export function getAppointmentsForDay(ctx: Ctx, date: string) {
  return getAppointmentsForRange(ctx, date, date);
}

/** Non-cancelled appointments from `from` to `to` (inclusive), by date and time. */
export function getAppointmentsForRange(ctx: Ctx, from: string, to: string) {
  return ctx.db
    .select({
      id: s.appointments.id,
      date: s.appointments.date,
      operatoryId: s.appointments.operatoryId,
      providerId: s.appointments.providerId,
      startMin: s.appointments.startMin,
      durationMin: s.appointments.durationMin,
      status: s.appointments.status,
      reason: s.appointments.reason,
      note: s.appointments.note,
      source: s.appointments.source,
      pendingApproval: s.appointments.pendingApproval,
      asap: s.appointments.asap,
      asapPrefs: s.appointments.asapPrefs,
      asapNote: s.appointments.asapNote,
      recallTypeId: s.appointments.recallTypeId,
      patientId: s.patients.id,
      patientName: sql<string>`${s.patients.firstName} || ' ' || ${s.patients.lastName}`,
      chartNo: s.patients.chartNo,
      medicalAlerts: s.patients.medicalAlerts,
      providerAbbr: s.providers.abbr,
      providerColor: s.providers.color,
    })
    .from(s.appointments)
    .innerJoin(s.patients, eq(s.patients.id, s.appointments.patientId))
    .innerJoin(s.providers, eq(s.providers.id, s.appointments.providerId))
    .where(
      and(
        eq(s.appointments.practiceId, ctx.practiceId),
        gte(s.appointments.date, from),
        lte(s.appointments.date, to),
        sql`${s.appointments.status} <> 'cancelled'`,
      ),
    )
    .orderBy(asc(s.appointments.date), asc(s.appointments.startMin));
}

export type DayAppointment = Awaited<ReturnType<typeof getAppointmentsForDay>>[number];

export function getPatientAppointments(ctx: Ctx, patientId: number) {
  return ctx.db
    .select({
      id: s.appointments.id,
      date: s.appointments.date,
      startMin: s.appointments.startMin,
      durationMin: s.appointments.durationMin,
      status: s.appointments.status,
      reason: s.appointments.reason,
      operatory: s.operatories.name,
      providerAbbr: s.providers.abbr,
    })
    .from(s.appointments)
    .innerJoin(s.operatories, eq(s.operatories.id, s.appointments.operatoryId))
    .innerJoin(s.providers, eq(s.providers.id, s.appointments.providerId))
    .where(and(eq(s.appointments.practiceId, ctx.practiceId), eq(s.appointments.patientId, patientId)))
    .orderBy(desc(s.appointments.date), desc(s.appointments.startMin));
}

// ---------------------------------------------------------------- reports

export async function productionByProvider(ctx: Ctx, from: string, to: string) {
  return ctx.db
    .select({
      providerId: s.providers.id,
      provider: sql<string>`${s.providers.firstName} || ' ' || ${s.providers.lastName}`,
      abbr: s.providers.abbr,
      procedures: sql<number>`count(*)::int`,
      productionCents: sql<number>`coalesce(sum(${s.chartEntries.feeCents}), 0)::int`,
    })
    .from(s.chartEntries)
    .innerJoin(s.providers, eq(s.providers.id, s.chartEntries.providerId))
    .where(
      and(
        eq(s.chartEntries.practiceId, ctx.practiceId),
        eq(s.chartEntries.status, "completed"),
        gte(s.chartEntries.completedOn, from),
        lte(s.chartEntries.completedOn, to),
      ),
    )
    .groupBy(s.providers.id)
    .orderBy(desc(sql`sum(${s.chartEntries.feeCents})`));
}

export async function ledgerTotalsByKind(ctx: Ctx, from: string, to: string) {
  return ctx.db
    .select({
      kind: s.ledgerEntries.kind,
      method: s.ledgerEntries.method,
      count: sql<number>`count(*)::int`,
      totalCents: sql<number>`coalesce(sum(${s.ledgerEntries.amountCents}), 0)::int`,
    })
    .from(s.ledgerEntries)
    .where(
      and(
        eq(s.ledgerEntries.practiceId, ctx.practiceId),
        gte(s.ledgerEntries.postedOn, from),
        lte(s.ledgerEntries.postedOn, to),
        inArray(s.ledgerEntries.kind, ["payment", "insurance_payment", "adjustment"]),
      ),
    )
    .groupBy(s.ledgerEntries.kind, s.ledgerEntries.method);
}

/** Practice-wide A/R aging across every guarantor. */
export async function practiceAging(ctx: Ctx) {
  const rows = await ctx.db
    .select({ guarantorId: s.ledgerEntries.guarantorId, amountCents: s.ledgerEntries.amountCents, postedOn: s.ledgerEntries.postedOn })
    .from(s.ledgerEntries)
    .where(eq(s.ledgerEntries.practiceId, ctx.practiceId));
  const byG = new Map<number, typeof rows>();
  for (const r of rows) {
    const list = byG.get(r.guarantorId) ?? [];
    list.push(r);
    byG.set(r.guarantorId, list);
  }
  const total = { current: 0, d31_60: 0, d61_90: 0, over90: 0, credit: 0, balance: 0, accounts: 0 };
  for (const list of byG.values()) {
    const a = ageAccount(list, ctx.today);
    total.current += a.current;
    total.d31_60 += a.d31_60;
    total.d61_90 += a.d61_90;
    total.over90 += a.over90;
    total.credit += a.credit;
    total.balance += a.balance;
    if (a.balance > 0) total.accounts++;
  }
  return total;
}
