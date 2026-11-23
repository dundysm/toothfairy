import { and, asc, eq, gte, lte, notInArray } from "drizzle-orm";
import * as s from "./schema";
import type { AnyDb } from "./recall-setup";
import { providerAvailability } from "./provider-hours";
import { cleanHours, DEFAULT_HOURS, type Busy } from "../lib/availability";
import { addDays } from "../lib/dates";
import { findOpenings, TIME_WINDOWS, type Opening } from "../lib/find-time";

/*
 * Staff "Find a time": loads office hours, provider schedules and bookings
 * for the search window and runs the pure search in src/lib/find-time.ts.
 */

export type FindInput = {
  durationMin: number;
  who: { kind: "provider"; id: number } | { kind: "dentist" } | { kind: "hygienist" } | { kind: "any" };
  operatoryId: number | null;
  weekdays: number[];
  window: keyof typeof TIME_WINDOWS;
  fromDate: string;
  patientId: number | null;
  preferProviderId: number | null; // e.g. the patient's own dentist, tried first
};

export async function findTimesFor(db: AnyDb, practiceId: number, f: FindInput, now: { date: string; minutes: number }, horizonDays = 120): Promise<{ openings: Opening[]; searchedTo: string }> {
  const from = f.fromDate < now.date ? now.date : f.fromDate;
  const to = addDays(from, horizonDays - 1);
  const [loc] = await db.select().from(s.locations).where(eq(s.locations.practiceId, practiceId)).orderBy(asc(s.locations.id)).limit(1);
  const [ops, provs] = await Promise.all([
    db.select({ id: s.operatories.id }).from(s.operatories).where(and(eq(s.operatories.practiceId, practiceId), eq(s.operatories.active, true))).orderBy(asc(s.operatories.sort), asc(s.operatories.id)),
    db.select({ id: s.providers.id, kind: s.providers.kind, lastName: s.providers.lastName }).from(s.providers).where(and(eq(s.providers.practiceId, practiceId), eq(s.providers.active, true))).orderBy(asc(s.providers.lastName)),
  ]);
  let providerIds =
    f.who.kind === "provider" ? provs.filter((p) => p.id === (f.who as { id: number }).id).map((p) => p.id) : provs.filter((p) => (f.who.kind === "any" ? p.kind !== "assistant" : p.kind === f.who.kind)).map((p) => p.id);
  if (f.preferProviderId && providerIds.includes(f.preferProviderId)) providerIds = [f.preferProviderId, ...providerIds.filter((p) => p !== f.preferProviderId)];
  const operatoryIds = f.operatoryId ? ops.filter((o) => o.id === f.operatoryId).map((o) => o.id) : ops.map((o) => o.id);
  const live = notInArray(s.appointments.status, ["cancelled", "broken"]);
  const range = and(eq(s.appointments.practiceId, practiceId), gte(s.appointments.date, from), lte(s.appointments.date, to), live);
  const [busy, providers, patientBusy] = await Promise.all([
    db.select({ operatoryId: s.appointments.operatoryId, providerId: s.appointments.providerId, date: s.appointments.date, startMin: s.appointments.startMin, durationMin: s.appointments.durationMin }).from(s.appointments).where(range) as Promise<Busy[]>,
    providerAvailability(db, practiceId, from, to),
    f.patientId ? db.select({ date: s.appointments.date, startMin: s.appointments.startMin, durationMin: s.appointments.durationMin }).from(s.appointments).where(and(range, eq(s.appointments.patientId, f.patientId))) : Promise.resolve([]),
  ]);
  const w = TIME_WINDOWS[f.window] ?? TIME_WINDOWS.any;
  const openings = findOpenings(
    { fromDate: from, horizonDays, durationMin: f.durationMin, providerIds, operatoryIds, weekdays: f.weekdays, fromMin: w.fromMin, toMin: w.toMin, startByMin: w.startByMin, earliest: now, maxPerDay: 4, maxDays: 8 },
    { hours: cleanHours(loc?.hours ?? DEFAULT_HOURS), closedDates: loc?.closedDates ?? [], step: Math.max(loc?.slotMin ?? 10, 5), busy, providers, patientBusy },
  );
  return { openings, searchedTo: openings.length ? openings[openings.length - 1].date : to };
}

/** Length and provider for a patient's next unscheduled phase of treatment (for "Find a time" from the unscheduled list). */
export async function nextPhaseFor(db: AnyDb, practiceId: number, patientId: number) {
  const rows = await db
    .select({ phase: s.chartEntries.phase, minutes: s.procedureCodes.defaultMinutes, providerId: s.chartEntries.providerId })
    .from(s.chartEntries)
    .innerJoin(s.procedureCodes, eq(s.procedureCodes.id, s.chartEntries.procedureCodeId))
    .where(and(eq(s.chartEntries.practiceId, practiceId), eq(s.chartEntries.patientId, patientId), eq(s.chartEntries.status, "planned")))
    .orderBy(asc(s.chartEntries.phase));
  if (!rows.length) return null;
  const phase = rows.filter((r) => r.phase === rows[0].phase);
  return { minutes: phase.reduce((t, r) => t + (r.minutes ?? 0), 0), providerId: phase.find((r) => r.providerId)?.providerId ?? null };
}
