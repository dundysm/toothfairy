import { and, asc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import * as s from "./schema";
import type { AnyDb } from "./recall-setup";
import { providerAvailability } from "./provider-hours";
import { workingOn } from "../lib/availability";
import { addDays } from "../lib/dates";
import { appointmentValues, recallVisitValue, summarize } from "../lib/production";

/*
 * Scheduled production for the schedule and the scheduled-vs-actual report.
 */

/** Each recall type's typical visit value (its own, else its first code's fee on the practice's default fee schedule). */
export async function recallValues(db: AnyDb, practiceId: number): Promise<Record<number, number>> {
  const [practice] = await db.select({ fs: s.practices.defaultFeeScheduleId }).from(s.practices).where(eq(s.practices.id, practiceId));
  const types = await db.select({ id: s.recallTypes.id, codes: s.recallTypes.codes, visitFeeCents: s.recallTypes.visitFeeCents }).from(s.recallTypes).where(eq(s.recallTypes.practiceId, practiceId));
  const codes = [...new Set(types.flatMap((t) => t.codes))];
  const fees =
    practice?.fs && codes.length
      ? await db
          .select({ code: s.procedureCodes.code, cents: s.fees.amountCents })
          .from(s.fees)
          .innerJoin(s.procedureCodes, eq(s.procedureCodes.id, s.fees.procedureCodeId))
          .where(and(eq(s.fees.feeScheduleId, practice.fs), eq(s.procedureCodes.practiceId, practiceId), inArray(s.procedureCodes.code, codes)))
      : [];
  const feeOf = new Map(fees.map((f) => [f.code, f.cents]));
  const out: Record<number, number> = {};
  for (const t of types) {
    const v = recallVisitValue(t, (c) => feeOf.get(c));
    if (v != null) out[t.id] = v;
  }
  return out;
}

/** Procedures attached to these visits, with whom each is credited to. */
export function attachedProcedures(db: AnyDb, practiceId: number, appointmentIds: number[]) {
  if (!appointmentIds.length) return Promise.resolve([]);
  return db
    .select({ appointmentId: s.chartEntries.appointmentId, providerId: s.chartEntries.providerId, status: s.chartEntries.status, feeCents: s.chartEntries.feeCents })
    .from(s.chartEntries)
    .where(and(eq(s.chartEntries.practiceId, practiceId), inArray(s.chartEntries.appointmentId, appointmentIds), inArray(s.chartEntries.status, ["planned", "completed"])));
}

export type ProviderProduction = {
  providerId: number;
  abbr: string;
  name: string;
  kind: string;
  scheduledCents: number;
  estimatedCents: number;
  actualCents: number;
  lostCents: number;
  goalCents: number | null; // daily goal × days they were working
  goalToDateCents: number | null; // the same, only for days up to today: what actual is measured against
  days: number;
  visits: number;
};

/**
 * For each provider over a date range: what's on (or was on) the schedule,
 * what was actually completed, what broken visits cost, and their goal for the
 * days they worked.
 */
export async function scheduledVsActual(db: AnyDb, practiceId: number, from: string, to: string, today = to): Promise<ProviderProduction[]> {
  const [provs, appts, values, actual, avail] = await Promise.all([
    db.select().from(s.providers).where(and(eq(s.providers.practiceId, practiceId), eq(s.providers.active, true))).orderBy(asc(s.providers.kind), asc(s.providers.lastName)),
    db
      .select({ id: s.appointments.id, providerId: s.appointments.providerId, status: s.appointments.status, recallTypeId: s.appointments.recallTypeId })
      .from(s.appointments)
      .where(and(eq(s.appointments.practiceId, practiceId), gte(s.appointments.date, from), lte(s.appointments.date, to))),
    recallValues(db, practiceId),
    db
      .select({ providerId: s.chartEntries.providerId, cents: sql<number>`coalesce(sum(${s.chartEntries.feeCents}), 0)::int` })
      .from(s.chartEntries)
      .where(and(eq(s.chartEntries.practiceId, practiceId), eq(s.chartEntries.status, "completed"), gte(s.chartEntries.completedOn, from), lte(s.chartEntries.completedOn, to)))
      .groupBy(s.chartEntries.providerId),
    providerAvailability(db, practiceId, from, to),
  ]);
  const procs = await attachedProcedures(db, practiceId, appts.map((a) => a.id));
  const vals = appointmentValues(appts, procs, values);
  const days: string[] = [];
  for (let d = from; d <= to && days.length < 400; d = addDays(d, 1)) days.push(d);
  const all = summarize(appts, vals); // credits each procedure to its own provider
  return provs
    .filter((p) => p.kind !== "assistant")
    .map((p) => {
      const mine = appts.filter((a) => a.providerId === p.id);
      const own = summarize(mine, vals);
      const workDays = avail[p.id] ? days.filter((d) => workingOn(avail[p.id], d).intervals.length > 0) : [];
      const worked = workDays.length;
      const workedToDate = workDays.filter((d) => d <= today).length;
      return {
        providerId: p.id,
        abbr: p.abbr,
        name: `${p.firstName} ${p.lastName}`,
        kind: p.kind,
        scheduledCents: all.byProvider[p.id] ?? 0,
        estimatedCents: own.estimatedCents,
        actualCents: actual.find((x) => x.providerId === p.id)?.cents ?? 0,
        lostCents: own.lostCents,
        goalCents: p.dailyGoalCents != null ? p.dailyGoalCents * worked : null,
        goalToDateCents: p.dailyGoalCents != null ? p.dailyGoalCents * workedToDate : null,
        days: worked,
        visits: own.visits,
      };
    });
}
