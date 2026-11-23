import { and, asc, desc, eq, gte, inArray, notInArray, or, sql } from "drizzle-orm";
import * as s from "./schema";
import type { AnyDb } from "./recall-setup";
import { addWorkingDays, labAlert, needsAttention, reopenedStatus, turnaroundFor, type LabAlert, type LabStatus } from "../lib/lab";
import { reasonFor } from "../lib/asap";
import { formatDate } from "../lib/dates";

/*
 * Lab cases: the lab directory, the case list with what each case needs, and
 * the cases riding on each appointment (for the schedule).
 */

const LIVE = ["scheduled", "confirmed", "arrived", "seated"] as const;
const short = (d: string) => formatDate(d, { weekday: "short", month: "short", day: "numeric", year: undefined });

export type Lab = typeof s.labs.$inferSelect;

export function listLabs(db: AnyDb, practiceId: number) {
  return db.select().from(s.labs).where(eq(s.labs.practiceId, practiceId)).orderBy(desc(s.labs.active), asc(s.labs.name));
}

/** Holidays and other closed dates: not counted as working days. */
export async function closedDates(db: AnyDb, practiceId: number): Promise<string[]> {
  const [loc] = await db.select({ closed: s.locations.closedDates }).from(s.locations).where(eq(s.locations.practiceId, practiceId)).orderBy(asc(s.locations.id)).limit(1);
  return loc?.closed ?? [];
}

/**
 * A visit later than the day the case was written (practice time). The prep
 * visit the impression was taken at is usually where the crown is booked; it
 * isn't the seat visit.
 */
const afterWritten = sql`${s.appointments.date} > (${s.labCases.createdAt} at time zone (select p.timezone from ${s.practices} p where p.id = ${s.labCases.practiceId}))::date`;

type SeatAppt = { id: number; date: string; startMin: number; status: string; explicit: boolean };

/**
 * The visit each case is delivered at: the one picked on the case if it's still
 * live, else the soonest live visit (today or later, after the case was written)
 * that its procedures are booked on.
 */
async function seatAppointments(db: AnyDb, cases: { id: number; seatAppointmentId: number | null }[], today: string): Promise<Map<number, SeatAppt>> {
  const out = new Map<number, SeatAppt>();
  if (!cases.length) return out;
  const explicitIds = cases.map((c) => c.seatAppointmentId).filter((x): x is number => x != null);
  const explicit = explicitIds.length
    ? await db.select({ id: s.appointments.id, date: s.appointments.date, startMin: s.appointments.startMin, status: s.appointments.status }).from(s.appointments).where(inArray(s.appointments.id, explicitIds))
    : [];
  const byId = new Map(explicit.map((a) => [a.id, a]));
  const derived = await db
    .select({ caseId: s.labCaseItems.labCaseId, id: s.appointments.id, date: s.appointments.date, startMin: s.appointments.startMin, status: s.appointments.status })
    .from(s.labCaseItems)
    .innerJoin(s.chartEntries, eq(s.chartEntries.id, s.labCaseItems.chartEntryId))
    .innerJoin(s.appointments, eq(s.appointments.id, s.chartEntries.appointmentId))
    .innerJoin(s.labCases, eq(s.labCases.id, s.labCaseItems.labCaseId))
    .where(and(inArray(s.labCaseItems.labCaseId, cases.map((c) => c.id)), inArray(s.appointments.status, [...LIVE]), gte(s.appointments.date, today), afterWritten))
    .orderBy(asc(s.appointments.date), asc(s.appointments.startMin));
  for (const c of cases) {
    const e = c.seatAppointmentId ? byId.get(c.seatAppointmentId) : undefined;
    if (e && e.status !== "cancelled" && e.status !== "broken") {
      out.set(c.id, { ...e, explicit: true });
      continue;
    }
    const d = derived.find((x) => x.caseId === c.id);
    if (d) out.set(c.id, { id: d.id, date: d.date, startMin: d.startMin, status: d.status, explicit: false });
  }
  return out;
}

async function itemsFor(db: AnyDb, caseIds: number[]) {
  if (!caseIds.length) return [];
  return db
    .select({
      caseId: s.labCaseItems.labCaseId,
      chartEntryId: s.chartEntries.id,
      code: s.procedureCodes.code,
      abbr: s.procedureCodes.abbr,
      description: s.procedureCodes.description,
      tooth: s.chartEntries.tooth,
      surfaces: s.chartEntries.surfaces,
      area: s.chartEntries.area,
      status: s.chartEntries.status,
      feeCents: s.chartEntries.feeCents,
    })
    .from(s.labCaseItems)
    .innerJoin(s.chartEntries, eq(s.chartEntries.id, s.labCaseItems.chartEntryId))
    .innerJoin(s.procedureCodes, eq(s.procedureCodes.id, s.chartEntries.procedureCodeId))
    .where(inArray(s.labCaseItems.labCaseId, caseIds))
    .orderBy(asc(s.labCaseItems.id));
}

export type LabView = "attention" | "unsent" | "out" | "back" | "open" | "done";

export type LabCaseRow = {
  id: number;
  status: LabStatus;
  description: string;
  patientId: number;
  patientName: string;
  chartNo: string | null;
  phone: string | null;
  labId: number;
  labName: string;
  providerAbbr: string | null;
  sentOn: string | null;
  dueOn: string | null;
  receivedOn: string | null;
  seatedOn: string | null;
  cancelledOn: string | null;
  costCents: number | null;
  remakeOfId: number | null;
  seat: SeatAppt | null;
  codes: string[];
  turnaround: number;
  plannedCount: number;
  alert: LabAlert | null;
};

/** Cases, newest activity first, each with its seat visit and what it needs. */
export async function labCaseRows(
  db: AnyDb,
  practiceId: number,
  today: string,
  f: { view?: LabView; labId?: number | null; providerId?: number | null; patientId?: number | null } = {},
): Promise<LabCaseRow[]> {
  const view = f.view ?? "open";
  const where = [eq(s.labCases.practiceId, practiceId)];
  if (f.labId) where.push(eq(s.labCases.labId, f.labId));
  if (f.providerId) where.push(eq(s.labCases.providerId, f.providerId));
  if (f.patientId) where.push(eq(s.labCases.patientId, f.patientId));
  if (view === "unsent") where.push(eq(s.labCases.status, "created"));
  else if (view === "out") where.push(eq(s.labCases.status, "sent"));
  else if (view === "back") where.push(eq(s.labCases.status, "received"));
  else if (view === "done") where.push(inArray(s.labCases.status, ["seated", "cancelled"]));
  else if (!f.patientId) where.push(notInArray(s.labCases.status, ["seated", "cancelled"]));
  const rows = await db
    .select({
      id: s.labCases.id,
      status: s.labCases.status,
      description: s.labCases.description,
      patientId: s.labCases.patientId,
      patientName: sql<string>`${s.patients.firstName} || ' ' || ${s.patients.lastName}`,
      chartNo: s.patients.chartNo,
      phone: s.patients.phone,
      labId: s.labCases.labId,
      labName: s.labs.name,
      turnaroundDays: s.labs.turnaroundDays,
      turnarounds: s.labs.turnarounds,
      providerAbbr: s.providers.abbr,
      sentOn: s.labCases.sentOn,
      dueOn: s.labCases.dueOn,
      receivedOn: s.labCases.receivedOn,
      seatedOn: s.labCases.seatedOn,
      cancelledOn: s.labCases.cancelledOn,
      costCents: s.labCases.costCents,
      remakeOfId: s.labCases.remakeOfId,
      seatAppointmentId: s.labCases.seatAppointmentId,
    })
    .from(s.labCases)
    .innerJoin(s.patients, eq(s.patients.id, s.labCases.patientId))
    .innerJoin(s.labs, eq(s.labs.id, s.labCases.labId))
    .leftJoin(s.providers, eq(s.providers.id, s.labCases.providerId))
    .where(and(...where))
    .orderBy(desc(sql`coalesce(${s.labCases.seatedOn}, ${s.labCases.cancelledOn}, ${s.labCases.receivedOn}, ${s.labCases.sentOn}, ${s.labCases.createdAt}::date)`), desc(s.labCases.id))
    .limit(view === "done" ? 200 : 500);
  const [seats, items, closed] = await Promise.all([seatAppointments(db, rows, today), itemsFor(db, rows.map((r) => r.id)), closedDates(db, practiceId)]);
  const out = rows.map(({ turnaroundDays, turnarounds, ...r }): LabCaseRow => {
    const mine = items.filter((i) => i.caseId === r.id);
    const codes = mine.map((i) => i.code);
    const seat = seats.get(r.id) ?? null;
    const turnaround = turnaroundFor({ turnaroundDays, turnarounds }, codes);
    return {
      ...r,
      seat,
      codes,
      turnaround,
      plannedCount: mine.filter((i) => i.status === "planned").length,
      alert: labAlert(r, { today, seatDate: seat?.date ?? null, turnaround, closed, label: short }),
    };
  });
  if (view === "attention") return out.filter((r) => needsAttention(r.alert)).sort((a, b) => Number(b.alert?.level === "danger") - Number(a.alert?.level === "danger") || (a.seat?.date ?? "9999").localeCompare(b.seat?.date ?? "9999"));
  if (view === "out") return out.sort((a, b) => (a.dueOn ?? "9999").localeCompare(b.dueOn ?? "9999"));
  return out;
}

/** How many open cases need someone to do something (for the header). */
export async function labAttentionCount(db: AnyDb, practiceId: number, today: string) {
  return (await labCaseRows(db, practiceId, today, { view: "attention" })).length;
}

export type ApptLabCase = { id: number; status: LabStatus; description: string; labName: string; dueOn: string | null; alert: LabAlert | null };

/** Open (and seated) cases riding on each of these appointments: for the schedule's lab badge and warnings. */
export async function casesForAppointments(db: AnyDb, practiceId: number, apptIds: number[], today: string): Promise<Record<number, ApptLabCase[]>> {
  const out: Record<number, ApptLabCase[]> = {};
  if (!apptIds.length) return out;
  const viaItems = db
    .select({ id: s.labCaseItems.labCaseId })
    .from(s.labCaseItems)
    .innerJoin(s.chartEntries, eq(s.chartEntries.id, s.labCaseItems.chartEntryId))
    .where(inArray(s.chartEntries.appointmentId, apptIds));
  const rows = await db
    .select({
      id: s.labCases.id,
      status: s.labCases.status,
      description: s.labCases.description,
      labName: s.labs.name,
      turnaroundDays: s.labs.turnaroundDays,
      turnarounds: s.labs.turnarounds,
      sentOn: s.labCases.sentOn,
      dueOn: s.labCases.dueOn,
      receivedOn: s.labCases.receivedOn,
      seatAppointmentId: s.labCases.seatAppointmentId,
    })
    .from(s.labCases)
    .innerJoin(s.labs, eq(s.labs.id, s.labCases.labId))
    .where(and(eq(s.labCases.practiceId, practiceId), sql`${s.labCases.status} <> 'cancelled'`, or(inArray(s.labCases.seatAppointmentId, apptIds), inArray(s.labCases.id, viaItems))));
  if (!rows.length) return out;
  // past visits count too here: the schedule shows what was seated on them
  const explicitIds = rows.map((r) => r.seatAppointmentId).filter((x): x is number => x != null);
  const explicit = explicitIds.length ? await db.select({ id: s.appointments.id, date: s.appointments.date, status: s.appointments.status }).from(s.appointments).where(inArray(s.appointments.id, explicitIds)) : [];
  const viaAppt = await db
    .select({ caseId: s.labCaseItems.labCaseId, apptId: s.chartEntries.appointmentId })
    .from(s.labCaseItems)
    .innerJoin(s.chartEntries, eq(s.chartEntries.id, s.labCaseItems.chartEntryId))
    .innerJoin(s.appointments, eq(s.appointments.id, s.chartEntries.appointmentId))
    .innerJoin(s.labCases, eq(s.labCases.id, s.labCaseItems.labCaseId))
    .where(and(inArray(s.labCaseItems.labCaseId, rows.map((r) => r.id)), inArray(s.chartEntries.appointmentId, apptIds), afterWritten));
  const [items, closed, dates] = await Promise.all([
    itemsFor(db, rows.map((r) => r.id)),
    closedDates(db, practiceId),
    db.select({ id: s.appointments.id, date: s.appointments.date }).from(s.appointments).where(inArray(s.appointments.id, apptIds)),
  ]);
  const dateOf = new Map(dates.map((d) => [d.id, d.date]));
  for (const r of rows) {
    const e = explicit.find((a) => a.id === r.seatAppointmentId);
    const live = e && e.status !== "cancelled" && e.status !== "broken";
    // a case with its own seat visit shows only there; otherwise on each visit its procedures are booked on
    const targets = live ? (apptIds.includes(e.id) ? [e.id] : []) : [...new Set(viaAppt.filter((v) => v.caseId === r.id && v.apptId != null).map((v) => v.apptId as number))];
    const codes = items.filter((i) => i.caseId === r.id).map((i) => i.code);
    for (const t of targets) {
      const seatDate = dateOf.get(t) ?? null;
      (out[t] ??= []).push({
        id: r.id,
        status: r.status,
        description: r.description,
        labName: r.labName,
        dueOn: r.dueOn,
        alert: labAlert(r, { today, seatDate, turnaround: turnaroundFor(r, codes), closed, label: short }),
      });
    }
  }
  return out;
}

/** One case with its procedures, history, remakes and the patient's upcoming visits (to pick the seat visit). */
export async function labCaseDetail(db: AnyDb, practiceId: number, id: number, today: string) {
  const [c] = await db
    .select({
      c: s.labCases,
      patientName: sql<string>`${s.patients.firstName} || ' ' || ${s.patients.lastName}`,
      chartNo: s.patients.chartNo,
      birthDate: s.patients.birthDate,
      sex: s.patients.sex,
      phone: s.patients.phone,
      lab: s.labs,
    })
    .from(s.labCases)
    .innerJoin(s.patients, eq(s.patients.id, s.labCases.patientId))
    .innerJoin(s.labs, eq(s.labs.id, s.labCases.labId))
    .where(and(eq(s.labCases.practiceId, practiceId), eq(s.labCases.id, id)));
  if (!c) return null;
  const [items, events, related, upcoming, seats, closed] = await Promise.all([
    itemsFor(db, [id]),
    db
      .select({ id: s.labCaseEvents.id, kind: s.labCaseEvents.kind, note: s.labCaseEvents.note, at: s.labCaseEvents.createdAt, user: s.users.name })
      .from(s.labCaseEvents)
      .leftJoin(s.users, eq(s.users.id, s.labCaseEvents.userId))
      .where(eq(s.labCaseEvents.labCaseId, id))
      .orderBy(desc(s.labCaseEvents.createdAt), desc(s.labCaseEvents.id)),
    db
      .select({ id: s.labCases.id, status: s.labCases.status, remakeOfId: s.labCases.remakeOfId, createdAt: s.labCases.createdAt })
      .from(s.labCases)
      .where(and(eq(s.labCases.practiceId, practiceId), or(eq(s.labCases.remakeOfId, id), c.c.remakeOfId ? eq(s.labCases.id, c.c.remakeOfId) : sql`false`))),
    db
      .select({ id: s.appointments.id, date: s.appointments.date, startMin: s.appointments.startMin, reason: s.appointments.reason, status: s.appointments.status })
      .from(s.appointments)
      .where(and(eq(s.appointments.practiceId, practiceId), eq(s.appointments.patientId, c.c.patientId), inArray(s.appointments.status, [...LIVE]), gte(s.appointments.date, today)))
      .orderBy(asc(s.appointments.date), asc(s.appointments.startMin)),
    seatAppointments(db, [c.c], today),
    closedDates(db, practiceId),
  ]);
  const seat = seats.get(id) ?? null;
  const codes = items.map((i) => i.code);
  const turnaround = turnaroundFor(c.lab, codes);
  return {
    ...c,
    items,
    events,
    remakeOf: related.find((r) => r.id === c.c.remakeOfId) ?? null,
    remakes: related.filter((r) => r.remakeOfId === id),
    upcoming,
    seat,
    turnaround,
    closed,
    alert: labAlert(c.c, { today, seatDate: seat?.date ?? null, turnaround, closed, label: short }),
  };
}

export type LabCaseDetail = NonNullable<Awaited<ReturnType<typeof labCaseDetail>>>;

/** Planned procedures already on an open case (so they aren't put on a second one). */
export async function entriesOnOpenCases(db: AnyDb, practiceId: number, entryIds: number[], exceptCaseId?: number) {
  if (!entryIds.length) return [];
  return db
    .select({ chartEntryId: s.labCaseItems.chartEntryId, caseId: s.labCases.id, status: s.labCases.status })
    .from(s.labCaseItems)
    .innerJoin(s.labCases, eq(s.labCases.id, s.labCaseItems.labCaseId))
    .where(
      and(
        eq(s.labCases.practiceId, practiceId),
        inArray(s.labCaseItems.chartEntryId, entryIds),
        notInArray(s.labCases.status, ["cancelled"]),
        exceptCaseId ? sql`${s.labCases.id} <> ${exceptCaseId}` : sql`true`,
      ),
    );
}

/** Lab bills by lab for cases sent in a date range. */
export async function labSpend(db: AnyDb, practiceId: number, from: string, to: string) {
  return db
    .select({
      labId: s.labCases.labId,
      cases: sql<number>`count(*)::int`,
      billed: sql<number>`count(${s.labCases.costCents})::int`,
      costCents: sql<number>`coalesce(sum(${s.labCases.costCents}), 0)::int`,
      remakes: sql<number>`count(${s.labCases.remakeOfId})::int`,
      late: sql<number>`count(*) filter (where ${s.labCases.receivedOn} > ${s.labCases.dueOn})::int`,
    })
    .from(s.labCases)
    .where(and(eq(s.labCases.practiceId, practiceId), gte(s.labCases.sentOn, from), sql`${s.labCases.sentOn} <= ${to}`))
    .groupBy(s.labCases.labId);
}

/** "PFM crown #30, #31"-style description from procedures. */
export const describeItems = (items: Parameters<typeof reasonFor>[0]) => reasonFor(items);

// ---------------------------------------------------------------- writes (shared by the server actions, the seed and tests)

export type NewLabCase = {
  patientId: number;
  labId: number;
  providerId: number | null;
  entryIds: number[];
  description: string;
  shade?: string | null;
  material?: string | null;
  enclosures?: string[];
  instructions?: string | null;
  seatAppointmentId?: number | null;
  /** Sent right away: the date it went out and when it's due back (due defaults to the lab's turnaround). */
  sentOn?: string | null;
  dueOn?: string | null;
  remakeOfId?: number | null;
  remakeReason?: string | null;
};

/** Create a case for a patient's procedures. Rejects procedures of another patient or already on an open case. */
export async function createLabCase(db: AnyDb, practiceId: number, userId: number | null, input: NewLabCase, today: string): Promise<number> {
  const [lab] = await db.select().from(s.labs).where(and(eq(s.labs.practiceId, practiceId), eq(s.labs.id, input.labId)));
  if (!lab) throw new Error("Lab not found");
  const [pt] = await db.select({ id: s.patients.id }).from(s.patients).where(and(eq(s.patients.practiceId, practiceId), eq(s.patients.id, input.patientId)));
  if (!pt) throw new Error("Patient not found");
  const entryIds = [...new Set(input.entryIds)];
  const entries = entryIds.length
    ? await db
        .select({ id: s.chartEntries.id, code: s.procedureCodes.code, patientId: s.chartEntries.patientId })
        .from(s.chartEntries)
        .innerJoin(s.procedureCodes, eq(s.procedureCodes.id, s.chartEntries.procedureCodeId))
        .where(and(eq(s.chartEntries.practiceId, practiceId), inArray(s.chartEntries.id, entryIds)))
    : [];
  if (entries.length !== entryIds.length || entries.some((e) => e.patientId !== input.patientId)) throw new Error("A procedure isn't this patient's");
  const taken = (await entriesOnOpenCases(db, practiceId, entryIds)).filter((t) => t.caseId !== input.remakeOfId);
  if (taken.length) throw new Error(`Already on lab case #${taken[0].caseId}`);
  if (input.seatAppointmentId) await ownAppt(db, practiceId, input.patientId, input.seatAppointmentId);
  const sentOn = input.sentOn ?? null;
  const dueOn = sentOn ? (input.dueOn ?? (await dueFrom(db, practiceId, lab, sentOn, entries.map((e) => e.code)))) : (input.dueOn ?? null);
  if (sentOn && sentOn > today) throw new Error("The sent date can't be in the future");
  if (sentOn && dueOn && dueOn < sentOn) throw new Error("Due back can't be before it was sent");
  return db.transaction(async (tx) => {
    const [c] = await tx
      .insert(s.labCases)
      .values({
        practiceId,
        patientId: input.patientId,
        labId: lab.id,
        providerId: input.providerId,
        status: sentOn ? "sent" : "created",
        description: input.description.trim() || "Lab case",
        shade: input.shade?.trim() || null,
        material: input.material?.trim() || null,
        enclosures: input.enclosures ?? [],
        instructions: input.instructions?.trim() || null,
        seatAppointmentId: input.seatAppointmentId ?? null,
        sentOn,
        dueOn,
        remakeOfId: input.remakeOfId ?? null,
        remakeReason: input.remakeReason?.trim() || null,
        createdBy: userId,
      })
      .returning({ id: s.labCases.id });
    if (entryIds.length) await tx.insert(s.labCaseItems).values(entryIds.map((chartEntryId) => ({ labCaseId: c.id, chartEntryId })));
    await tx.insert(s.labCaseEvents).values({ labCaseId: c.id, kind: "created", userId, note: input.remakeOfId ? `Remake of case #${input.remakeOfId}${input.remakeReason ? `: ${input.remakeReason}` : ""}` : null });
    if (sentOn) await tx.insert(s.labCaseEvents).values({ labCaseId: c.id, kind: "sent", userId, note: dueOn ? `Due back ${short(dueOn)}` : null });
    return c.id;
  });
}

async function ownAppt(db: AnyDb, practiceId: number, patientId: number, apptId: number) {
  const [a] = await db.select({ id: s.appointments.id }).from(s.appointments).where(and(eq(s.appointments.practiceId, practiceId), eq(s.appointments.patientId, patientId), eq(s.appointments.id, apptId)));
  if (!a) throw new Error("That visit isn't this patient's");
}

async function dueFrom(db: AnyDb, practiceId: number, lab: Lab, sentOn: string, codes: string[]) {
  return addWorkingDays(sentOn, turnaroundFor(lab, codes), await closedDates(db, practiceId));
}

export async function getCase(db: AnyDb, practiceId: number, id: number) {
  const [c] = await db.select().from(s.labCases).where(and(eq(s.labCases.practiceId, practiceId), eq(s.labCases.id, id)));
  if (!c) throw new Error("Lab case not found");
  return c;
}

type EventKind = (typeof s.labCaseEvents.$inferInsert)["kind"];
const event = (db: AnyDb, labCaseId: number, kind: EventKind, userId: number | null, note?: string | null) => db.insert(s.labCaseEvents).values({ labCaseId, kind, userId, note: note || null });

/** Mark a case sent. Due back defaults to the lab's turnaround for its procedures. */
export async function markSent(db: AnyDb, practiceId: number, userId: number | null, id: number, v: { sentOn: string; dueOn?: string | null; shipping?: string | null; labCaseNo?: string | null }, today: string) {
  const c = await getCase(db, practiceId, id);
  if (c.status !== "created") throw new Error("This case has already been sent");
  if (v.sentOn > today) throw new Error("The sent date can't be in the future");
  const [lab] = await db.select().from(s.labs).where(eq(s.labs.id, c.labId));
  const codes = (await itemsFor(db, [id])).map((i) => i.code);
  const dueOn = v.dueOn || (await dueFrom(db, practiceId, lab, v.sentOn, codes));
  if (dueOn < v.sentOn) throw new Error("Due back can't be before it was sent");
  const shipping = v.shipping?.trim() || null;
  await db
    .update(s.labCases)
    .set({ status: "sent", sentOn: v.sentOn, dueOn, shipping: shipping ?? c.shipping, labCaseNo: v.labCaseNo?.trim() || c.labCaseNo })
    .where(eq(s.labCases.id, id));
  await event(db, id, "sent", userId, `Due back ${short(dueOn)}${shipping ? ` · ${shipping}` : ""}`);
  return { dueOn };
}

/** Back from the lab: checked in, with the bill if it came with the case. */
export async function markReceived(db: AnyDb, practiceId: number, userId: number | null, id: number, v: { receivedOn: string; note?: string | null; costCents?: number | null; invoiceNo?: string | null }, today: string) {
  const c = await getCase(db, practiceId, id);
  if (c.status !== "sent") throw new Error("Only a case at the lab can be checked in");
  if (v.receivedOn > today) throw new Error("The received date can't be in the future");
  if (c.sentOn && v.receivedOn < c.sentOn) throw new Error("It can't be back before it was sent");
  const note = v.note?.trim() || null;
  await db
    .update(s.labCases)
    .set({ status: "received", receivedOn: v.receivedOn, receiveNote: note, costCents: v.costCents ?? c.costCents, invoiceNo: v.invoiceNo?.trim() || c.invoiceNo })
    .where(eq(s.labCases.id, id));
  const late = c.dueOn && v.receivedOn > c.dueOn ? ` (was due ${short(c.dueOn)})` : "";
  await event(db, id, "received", userId, `${note ?? "Checked in"}${late}`);
}

/** Delivered to the patient. */
export async function markSeated(db: AnyDb, practiceId: number, userId: number | null, id: number, seatedOn: string, today: string) {
  const c = await getCase(db, practiceId, id);
  if (c.status !== "received") throw new Error("Check the case in from the lab before seating it");
  if (seatedOn > today) throw new Error("The seat date can't be in the future");
  if (c.receivedOn && seatedOn < c.receivedOn) throw new Error("It can't be seated before it came back");
  await db.update(s.labCases).set({ status: "seated", seatedOn }).where(eq(s.labCases.id, id));
  await event(db, id, "seated", userId);
}

export async function cancelCase(db: AnyDb, practiceId: number, userId: number | null, id: number, reason: string | null, today: string) {
  const c = await getCase(db, practiceId, id);
  if (c.status === "seated" || c.status === "cancelled") throw new Error(`This case is already ${c.status}`);
  await db.update(s.labCases).set({ status: "cancelled", cancelledOn: today }).where(eq(s.labCases.id, id));
  await event(db, id, "cancelled", userId, reason?.trim() || null);
}

/** Undo a cancel: back to the status its dates say. */
export async function reopenCase(db: AnyDb, practiceId: number, userId: number | null, id: number) {
  const c = await getCase(db, practiceId, id);
  if (c.status !== "cancelled") throw new Error("Only a cancelled case can be reopened");
  const [remake] = await db.select({ id: s.labCases.id }).from(s.labCases).where(and(eq(s.labCases.remakeOfId, id), sql`${s.labCases.status} <> 'cancelled'`));
  if (remake) throw new Error(`Case #${remake.id} is a remake of this one; cancel that first`);
  const taken = await entriesOnOpenCases(db, practiceId, (await itemsFor(db, [id])).map((i) => i.chartEntryId), id);
  if (taken.length) throw new Error(`Its procedures are on case #${taken[0].caseId} now`);
  const status = reopenedStatus(c);
  await db.update(s.labCases).set({ status, cancelledOn: null }).where(eq(s.labCases.id, id));
  await event(db, id, "reopened", userId);
  return status;
}

/** Send it back: a new case for the same procedures and prescription; this one is closed as remade. */
export async function remakeCase(db: AnyDb, practiceId: number, userId: number | null, id: number, reason: string, today: string) {
  const c = await getCase(db, practiceId, id);
  if (c.status === "cancelled" || c.status === "created") throw new Error(c.status === "created" ? "This case hasn't been sent yet; edit it instead" : "This case is cancelled");
  if (!reason.trim()) throw new Error("Say what was wrong, for the lab");
  const entryIds = (await itemsFor(db, [id])).map((i) => i.chartEntryId);
  const newId = await createLabCase(
    db,
    practiceId,
    userId,
    {
      patientId: c.patientId,
      labId: c.labId,
      providerId: c.providerId,
      entryIds,
      description: c.description,
      shade: c.shade,
      material: c.material,
      enclosures: c.enclosures,
      instructions: c.instructions,
      seatAppointmentId: c.seatAppointmentId,
      remakeOfId: id,
      remakeReason: reason,
    },
    today,
  );
  // a seated case stays seated (the remake replaces it later); anything else is closed
  if (c.status !== "seated") await db.update(s.labCases).set({ status: "cancelled", cancelledOn: today }).where(eq(s.labCases.id, id));
  await event(db, id, "remake", userId, `Remade as case #${newId}: ${reason.trim()}`);
  return newId;
}

/**
 * After procedures are completed: a case that's back from the lab and has all
 * its procedures done was evidently seated, so mark it. Returns the case ids.
 */
export async function seatFinishedCases(db: AnyDb, practiceId: number, userId: number | null, entryIds: number[], today: string): Promise<number[]> {
  if (!entryIds.length) return [];
  const touched = await db
    .selectDistinct({ id: s.labCases.id })
    .from(s.labCaseItems)
    .innerJoin(s.labCases, eq(s.labCases.id, s.labCaseItems.labCaseId))
    .where(and(eq(s.labCases.practiceId, practiceId), eq(s.labCases.status, "received"), inArray(s.labCaseItems.chartEntryId, entryIds)));
  const seated: number[] = [];
  for (const { id } of touched) {
    const items = await itemsFor(db, [id]);
    if (items.length && items.every((i) => i.status === "completed")) {
      await db.update(s.labCases).set({ status: "seated", seatedOn: today }).where(eq(s.labCases.id, id));
      await event(db, id, "seated", userId, "Its procedures were completed");
      seated.push(id);
    }
  }
  return seated;
}

/** Before deleting a planned procedure: refuse if it's on an open case, else drop it from closed ones. */
export async function releaseEntry(db: AnyDb, practiceId: number, entryId: number) {
  const on = await entriesOnOpenCases(db, practiceId, [entryId]);
  const open = on.find((x) => x.status !== "seated");
  if (open) throw new Error(`It's on lab case #${open.caseId}; cancel or change the case first`);
  await db.delete(s.labCaseItems).where(eq(s.labCaseItems.chartEntryId, entryId));
}
