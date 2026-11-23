import { and, asc, desc, eq, gte, inArray, ne, notInArray, sql } from "drizzle-orm";
import * as s from "./schema";
import type { AnyDb } from "./recall-setup";
import { providerAvailability } from "./provider-hours";
import { cleanHours, DEFAULT_HOURS, dayOfWeek, findSlots, type Busy } from "../lib/availability";
import { fitsOpening, openingAt, prefsAllow, type AsapPrefs } from "../lib/asap";
import { addDays } from "../lib/dates";

/*
 * Follow-up lists: treatment that's planned but not booked, and the ASAP list
 * (booked patients who'd take an earlier time).
 */

const LIVE = ["scheduled", "confirmed", "arrived", "seated"] as const;

/**
 * A planned procedure counts as scheduled while it's attached to a live
 * appointment today or later. A cancelled, broken or past appointment leaves
 * it unscheduled again, without anyone having to detach it.
 */
const scheduledAppt = (today: string) => sql<number | null>`(
  select a.id from ${s.appointments} a
  where a.id = ${s.chartEntries.appointmentId} and a.status in ('scheduled','confirmed','arrived','seated') and a.date >= ${today}
)`;

// ---------------------------------------------------------------- planned treatment

function parseLab(v: string | null) {
  if (!v) return null;
  const [id, status, due] = v.split("|");
  return { id: Number(id), status, dueOn: due || null };
}

export type PlannedItem = {
  id: number;
  code: string;
  abbr: string;
  description: string;
  tooth: string | null;
  surfaces: string | null;
  area: string | null;
  feeCents: number;
  minutes: number;
  phase: number;
  planId: number | null;
  planName: string | null;
  planStatus: "proposed" | "accepted" | "rejected" | "completed" | null;
  providerId: number | null;
  createdAt: Date;
  scheduledApptId: number | null;
  scheduledDate: string | null;
  scheduledStart: number | null;
  /** The open lab case it is on, if any: "created" (not sent) | "sent" | "received". */
  lab: { id: number; status: string; dueOn: string | null } | null;
};

/** Newest open lab case for a chart entry, as "id|status|due". */
const openLabCase = sql<string | null>`(
  select lc.id || '|' || lc.status || '|' || coalesce(lc.due_on::text, '') from ${s.labCaseItems} li join ${s.labCases} lc on lc.id = li.lab_case_id
  where li.chart_entry_id = ${s.chartEntries.id} and lc.status in ('created','sent','received')
  order by lc.id desc limit 1
)`;

/** One patient's planned procedures, with the appointment each is booked on (if any). Rejected plans left out. */
export async function plannedFor(db: AnyDb, practiceId: number, patientId: number, today: string): Promise<PlannedItem[]> {
  const rows = await db
    .select({
      id: s.chartEntries.id,
      code: s.procedureCodes.code,
      abbr: s.procedureCodes.abbr,
      description: s.procedureCodes.description,
      tooth: s.chartEntries.tooth,
      surfaces: s.chartEntries.surfaces,
      area: s.chartEntries.area,
      feeCents: s.chartEntries.feeCents,
      minutes: s.procedureCodes.defaultMinutes,
      phase: s.chartEntries.phase,
      planId: s.treatmentPlans.id,
      planName: s.treatmentPlans.name,
      planStatus: s.treatmentPlans.status,
      providerId: s.chartEntries.providerId,
      createdAt: s.chartEntries.createdAt,
      scheduledApptId: scheduledAppt(today),
      labCase: openLabCase,
    })
    .from(s.chartEntries)
    .innerJoin(s.procedureCodes, eq(s.procedureCodes.id, s.chartEntries.procedureCodeId))
    .leftJoin(s.treatmentPlans, eq(s.treatmentPlans.id, s.chartEntries.treatmentPlanId))
    .where(and(eq(s.chartEntries.practiceId, practiceId), eq(s.chartEntries.patientId, patientId), eq(s.chartEntries.status, "planned"), sql`coalesce(${s.treatmentPlans.status}, 'proposed') <> 'rejected'`))
    .orderBy(asc(s.chartEntries.phase), asc(s.chartEntries.id));
  const apptIds = [...new Set(rows.map((r) => r.scheduledApptId).filter((x): x is number => x != null))];
  const appts = apptIds.length ? await db.select({ id: s.appointments.id, date: s.appointments.date, startMin: s.appointments.startMin }).from(s.appointments).where(inArray(s.appointments.id, apptIds)) : [];
  const byId = new Map(appts.map((a) => [a.id, a]));
  return rows.map(({ labCase, ...r }) => ({ ...r, lab: parseLab(labCase), scheduledDate: r.scheduledApptId ? (byId.get(r.scheduledApptId)?.date ?? null) : null, scheduledStart: r.scheduledApptId ? (byId.get(r.scheduledApptId)?.startMin ?? null) : null }));
}

/**
 * Attach planned procedures to an appointment (the visit they'll be done at).
 * Only this patient's planned, not-yet-booked procedures; returns how many.
 */
export async function attachToAppointment(db: AnyDb, practiceId: number, appointmentId: number, entryIds: number[], today: string) {
  if (!entryIds.length) return 0;
  const [appt] = await db.select().from(s.appointments).where(and(eq(s.appointments.practiceId, practiceId), eq(s.appointments.id, appointmentId)));
  if (!appt) throw new Error("Appointment not found");
  const planned = await plannedFor(db, practiceId, appt.patientId, today);
  const ok = planned.filter((p) => entryIds.includes(p.id) && (p.scheduledApptId == null || p.scheduledApptId === appointmentId)).map((p) => p.id);
  if (ok.length !== entryIds.length) throw new Error("Some of those procedures are already booked on another visit, or aren't planned for this patient");
  await db.update(s.chartEntries).set({ appointmentId, providerId: appt.providerId }).where(and(eq(s.chartEntries.practiceId, practiceId), inArray(s.chartEntries.id, ok)));
  return ok.length;
}

/** Procedures attached to these appointments (planned or done), for the schedule. */
export async function proceduresOn(db: AnyDb, practiceId: number, appointmentIds: number[]) {
  if (!appointmentIds.length) return [];
  return db
    .select({ id: s.chartEntries.id, appointmentId: s.chartEntries.appointmentId, providerId: s.chartEntries.providerId, status: s.chartEntries.status, code: s.procedureCodes.code, abbr: s.procedureCodes.abbr, tooth: s.chartEntries.tooth, surfaces: s.chartEntries.surfaces, area: s.chartEntries.area, feeCents: s.chartEntries.feeCents })
    .from(s.chartEntries)
    .innerJoin(s.procedureCodes, eq(s.procedureCodes.id, s.chartEntries.procedureCodeId))
    .where(and(eq(s.chartEntries.practiceId, practiceId), inArray(s.chartEntries.appointmentId, appointmentIds), inArray(s.chartEntries.status, ["planned", "completed"])))
    .orderBy(asc(s.chartEntries.id));
}

export type UnscheduledFilters = { plan: "accepted" | "proposed" | "all"; providerId: number | null; minCents: number; olderThanDays: number; hideBooked: boolean };

export type UnscheduledRow = {
  patientId: number;
  name: string;
  firstName: string;
  chartNo: string;
  phone: string | null;
  email: string | null;
  textOk: boolean;
  emailOk: boolean;
  items: { id: number; procedureCodeId: number; category: string; code: string; abbr: string; tooth: string | null; surfaces: string | null; area: string | null; feeCents: number; phase: number; planStatus: string | null }[];
  totalCents: number;
  oldest: string; // date the oldest unscheduled procedure was planned
  planStatuses: string[];
  nextVisit: { date: string; startMin: number; reason: string | null } | null;
  lastContact: { at: string; channel: string; outcome: string | null } | null;
};

/** Patients with treatment planned but not booked, biggest first. */
export async function unscheduledTreatment(db: AnyDb, practiceId: number, today: string, f: UnscheduledFilters): Promise<UnscheduledRow[]> {
  const rows = await db
    .select({
      id: s.chartEntries.id,
      patientId: s.patients.id,
      firstName: s.patients.firstName,
      preferredName: s.patients.preferredName,
      lastName: s.patients.lastName,
      chartNo: s.patients.chartNo,
      phone: s.patients.phone,
      email: s.patients.email,
      textOk: s.patients.textOk,
      emailOk: s.patients.emailOk,
      procedureCodeId: s.chartEntries.procedureCodeId,
      category: s.procedureCodes.category,
      code: s.procedureCodes.code,
      abbr: s.procedureCodes.abbr,
      tooth: s.chartEntries.tooth,
      surfaces: s.chartEntries.surfaces,
      area: s.chartEntries.area,
      feeCents: s.chartEntries.feeCents,
      phase: s.chartEntries.phase,
      planStatus: s.treatmentPlans.status,
      providerId: s.chartEntries.providerId,
      createdOn: sql<string>`${s.chartEntries.createdAt}::date::text`,
    })
    .from(s.chartEntries)
    .innerJoin(s.patients, eq(s.patients.id, s.chartEntries.patientId))
    .innerJoin(s.procedureCodes, eq(s.procedureCodes.id, s.chartEntries.procedureCodeId))
    .leftJoin(s.treatmentPlans, eq(s.treatmentPlans.id, s.chartEntries.treatmentPlanId))
    .where(
      and(
        eq(s.chartEntries.practiceId, practiceId),
        eq(s.chartEntries.status, "planned"),
        eq(s.patients.status, "active"),
        sql`${scheduledAppt(today)} is null`,
        f.plan === "all" ? sql`coalesce(${s.treatmentPlans.status}, 'proposed') <> 'rejected'` : eq(s.treatmentPlans.status, f.plan),
        f.providerId ? eq(s.chartEntries.providerId, f.providerId) : undefined,
      ),
    )
    .orderBy(asc(s.chartEntries.phase), asc(s.chartEntries.id));

  const byPatient = new Map<number, UnscheduledRow>();
  for (const r of rows) {
    let p = byPatient.get(r.patientId);
    if (!p) {
      p = { patientId: r.patientId, name: `${r.firstName} ${r.lastName}`, firstName: r.preferredName || r.firstName, chartNo: r.chartNo, phone: r.phone, email: r.email, textOk: r.textOk, emailOk: r.emailOk, items: [], totalCents: 0, oldest: r.createdOn, planStatuses: [], nextVisit: null, lastContact: null };
      byPatient.set(r.patientId, p);
    }
    p.items.push({ id: r.id, procedureCodeId: r.procedureCodeId, category: r.category, code: r.code, abbr: r.abbr, tooth: r.tooth, surfaces: r.surfaces, area: r.area, feeCents: r.feeCents, phase: r.phase, planStatus: r.planStatus });
    p.totalCents += r.feeCents;
    if (r.createdOn < p.oldest) p.oldest = r.createdOn;
    const st = r.planStatus ?? "not on a plan";
    if (!p.planStatuses.includes(st)) p.planStatuses.push(st);
  }
  let list = [...byPatient.values()].filter((p) => p.totalCents >= f.minCents && p.oldest <= addDays(today, -f.olderThanDays));
  const ids = list.map((p) => p.patientId);
  if (ids.length) {
    const visits = await db
      .select({ patientId: s.appointments.patientId, date: s.appointments.date, startMin: s.appointments.startMin, reason: s.appointments.reason })
      .from(s.appointments)
      .where(and(eq(s.appointments.practiceId, practiceId), inArray(s.appointments.patientId, ids), gte(s.appointments.date, today), inArray(s.appointments.status, [...LIVE])))
      .orderBy(asc(s.appointments.date), asc(s.appointments.startMin));
    for (const v of visits) {
      const p = byPatient.get(v.patientId)!;
      p.nextVisit ??= { date: v.date, startMin: v.startMin, reason: v.reason };
    }
    const contacts = await db
      .select({ patientId: s.communications.patientId, at: s.communications.createdAt, channel: s.communications.channel, outcome: s.communications.outcome })
      .from(s.communications)
      .where(and(eq(s.communications.practiceId, practiceId), inArray(s.communications.patientId, ids), eq(s.communications.purpose, "treatment_followup")))
      .orderBy(desc(s.communications.createdAt));
    for (const c of contacts) {
      const p = byPatient.get(c.patientId!)!;
      p.lastContact ??= { at: c.at.toISOString(), channel: c.channel, outcome: c.outcome };
    }
  }
  if (f.hideBooked) list = list.filter((p) => !p.nextVisit);
  return list.sort((a, b) => b.totalCents - a.totalCents || a.oldest.localeCompare(b.oldest));
}

// ---------------------------------------------------------------- ASAP

export type AsapRow = {
  id: number;
  patientId: number;
  name: string;
  firstName: string;
  chartNo: string;
  phone: string | null;
  email: string | null;
  textOk: boolean;
  emailOk: boolean;
  date: string;
  startMin: number;
  durationMin: number;
  operatoryId: number;
  providerId: number;
  providerAbbr: string;
  reason: string | null;
  prefs: AsapPrefs | null;
  note: string | null;
  since: string | null;
  lastOffer: { at: string; channel: string; outcome: string | null } | null;
};

/** Booked visits whose patient wants an earlier time, longest-waiting first. */
export async function asapList(db: AnyDb, practiceId: number, today: string): Promise<AsapRow[]> {
  const rows = await db
    .select({
      id: s.appointments.id,
      patientId: s.patients.id,
      firstName: s.patients.firstName,
      preferredName: s.patients.preferredName,
      lastName: s.patients.lastName,
      chartNo: s.patients.chartNo,
      phone: s.patients.phone,
      email: s.patients.email,
      textOk: s.patients.textOk,
      emailOk: s.patients.emailOk,
      date: s.appointments.date,
      startMin: s.appointments.startMin,
      durationMin: s.appointments.durationMin,
      operatoryId: s.appointments.operatoryId,
      providerId: s.appointments.providerId,
      providerAbbr: s.providers.abbr,
      reason: s.appointments.reason,
      prefs: s.appointments.asapPrefs,
      note: s.appointments.asapNote,
      since: s.appointments.asapSince,
    })
    .from(s.appointments)
    .innerJoin(s.patients, eq(s.patients.id, s.appointments.patientId))
    .innerJoin(s.providers, eq(s.providers.id, s.appointments.providerId))
    .where(and(eq(s.appointments.practiceId, practiceId), eq(s.appointments.asap, true), gte(s.appointments.date, today), inArray(s.appointments.status, ["scheduled", "confirmed"]), eq(s.appointments.pendingApproval, false)))
    .orderBy(sql`${s.appointments.asapSince} asc nulls last`, asc(s.appointments.date));
  const ids = rows.map((r) => r.id);
  const offers = ids.length
    ? await db
        .select({ appointmentId: s.communications.appointmentId, at: s.communications.createdAt, channel: s.communications.channel, outcome: s.communications.outcome })
        .from(s.communications)
        .where(and(eq(s.communications.practiceId, practiceId), inArray(s.communications.appointmentId, ids), eq(s.communications.purpose, "asap_offer")))
        .orderBy(desc(s.communications.createdAt))
    : [];
  return rows.map((r) => {
    const o = offers.find((x) => x.appointmentId === r.id);
    return {
      ...r,
      name: `${r.firstName} ${r.lastName}`,
      firstName: r.preferredName || r.firstName,
      since: r.since?.toISOString() ?? null,
      lastOffer: o ? { at: o.at.toISOString(), channel: o.channel, outcome: o.outcome } : null,
    };
  });
}

/** Everything booked (not cancelled/broken) on one date, for opening and clash checks. */
async function dayAppointments(db: AnyDb, practiceId: number, date: string) {
  return db
    .select({ id: s.appointments.id, operatoryId: s.appointments.operatoryId, providerId: s.appointments.providerId, startMin: s.appointments.startMin, durationMin: s.appointments.durationMin })
    .from(s.appointments)
    .where(and(eq(s.appointments.practiceId, practiceId), eq(s.appointments.date, date), notInArray(s.appointments.status, ["cancelled", "broken"])));
}

/** The free time in a chair from `startMin` (to the next visit or the end of that block of hours). */
export async function openingFor(db: AnyDb, practiceId: number, slot: { date: string; operatoryId: number; startMin: number }) {
  const [loc] = await db.select().from(s.locations).where(eq(s.locations.practiceId, practiceId)).orderBy(asc(s.locations.id)).limit(1);
  if (loc?.closedDates?.includes(slot.date)) return null;
  const hours = cleanHours(loc?.hours ?? DEFAULT_HOURS)[String(dayOfWeek(slot.date))] ?? [];
  const day = await dayAppointments(db, practiceId, slot.date);
  const iv = openingAt(day, hours, slot.operatoryId, slot.startMin);
  return iv ? { ...iv, day } : null;
}

/** ASAP patients who could move into the opening at this chair and time, best first. */
export async function asapFitsFor(db: AnyDb, practiceId: number, slot: { date: string; operatoryId: number; startMin: number }, today: string) {
  const opening = await openingFor(db, practiceId, slot);
  if (!opening) return { opening: null, fits: [] };
  const cands = (await asapList(db, practiceId, today)).filter((c) => c.date >= slot.date);
  const providers = await db.select({ id: s.providers.id, kind: s.providers.kind }).from(s.providers).where(and(eq(s.providers.practiceId, practiceId), eq(s.providers.active, true)));
  const avail = await providerAvailability(db, practiceId, slot.date, slot.date);
  const fits = fitsOpening({ date: slot.date, start: opening.start, end: opening.end }, cands, { providers, avail, dayAppts: opening.day });
  return { opening: { date: slot.date, operatoryId: slot.operatoryId, start: opening.start, end: opening.end }, fits };
}

/**
 * Earlier times for one ASAP visit: same length, before its current date,
 * inside the patient's preferences, with their provider working and free.
 * Their usual chair first when it's free.
 */
export async function earlierTimesFor(db: AnyDb, practiceId: number, appointmentId: number, earliest: { date: string; minutes: number }, limit = 12) {
  const [a] = await db.select().from(s.appointments).where(and(eq(s.appointments.practiceId, practiceId), eq(s.appointments.id, appointmentId)));
  if (!a || a.date < earliest.date) return [];
  const [loc] = await db.select().from(s.locations).where(eq(s.locations.practiceId, practiceId)).orderBy(asc(s.locations.id)).limit(1);
  const ops = await db.select({ id: s.operatories.id }).from(s.operatories).where(and(eq(s.operatories.practiceId, practiceId), eq(s.operatories.active, true))).orderBy(asc(s.operatories.sort));
  const days = Math.min(120, Math.round((Date.parse(a.date) - Date.parse(earliest.date)) / 86_400_000) + 1);
  const busy: Busy[] = await db
    .select({ operatoryId: s.appointments.operatoryId, providerId: s.appointments.providerId, date: s.appointments.date, startMin: s.appointments.startMin, durationMin: s.appointments.durationMin })
    .from(s.appointments)
    .where(and(eq(s.appointments.practiceId, practiceId), gte(s.appointments.date, earliest.date), sql`${s.appointments.date} <= ${a.date}`, notInArray(s.appointments.status, ["cancelled", "broken"]), ne(s.appointments.id, a.id)));
  const providers = await providerAvailability(db, practiceId, earliest.date, a.date);
  const opIds = [a.operatoryId, ...ops.map((o) => o.id).filter((o) => o !== a.operatoryId)];
  const slots = findSlots({ fromDate: earliest.date, days, hours: cleanHours(loc?.hours ?? DEFAULT_HOURS), closedDates: loc?.closedDates ?? [], step: Math.max(loc?.slotMin ?? 15, 15), durationMin: a.durationMin, operatoryIds: opIds, providerIds: [a.providerId], busy, earliest, providers });
  const out: { date: string; startMin: number; operatoryId: number; providerId: number }[] = [];
  for (const d of slots) {
    // a few choices per day, an hour apart, so an empty day doesn't fill the list
    let n = 0;
    let last = -Infinity;
    for (const x of d.slots) {
      if (d.date === a.date && x.startMin >= a.startMin) continue;
      if (!prefsAllow(a.asapPrefs, d.date, x.startMin, x.startMin + a.durationMin)) continue;
      if (n >= 3 || x.startMin - last < 60) continue;
      n++;
      last = x.startMin;
      out.push({ date: d.date, ...x });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

/** How many visits are on the ASAP list (for the schedule header). */
export async function asapCount(db: AnyDb, practiceId: number, today: string) {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(s.appointments)
    .where(and(eq(s.appointments.practiceId, practiceId), eq(s.appointments.asap, true), gte(s.appointments.date, today), inArray(s.appointments.status, ["scheduled", "confirmed"])));
  return r?.n ?? 0;
}

/** Treatment plans created in a date range (practice time) with their totals, for case acceptance. */
export async function plansPresented(db: AnyDb, practiceId: number, from: string, to: string) {
  const [practice] = await db.select({ tz: s.practices.timezone }).from(s.practices).where(eq(s.practices.id, practiceId));
  const made = sql<string>`(${s.treatmentPlans.createdAt} at time zone ${practice?.tz ?? "America/New_York"})::date`;
  return db
    .select({
      id: s.treatmentPlans.id,
      status: s.treatmentPlans.status,
      totalCents: sql<number>`coalesce((select sum(ce.fee_cents) from ${s.chartEntries} ce where ce.treatment_plan_id = "treatment_plans"."id" and ce.status in ('planned','completed')), 0)::int`,
    })
    .from(s.treatmentPlans)
    .where(and(eq(s.treatmentPlans.practiceId, practiceId), sql`${made} between ${from} and ${to}`));
}
