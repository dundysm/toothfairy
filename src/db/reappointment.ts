import { sql, type SQL } from "drizzle-orm";
import { loadRecallRows, type AnyDb } from "./recall-setup";
import { classifyVisit, toCall, type ClassifiedVisit, type HygEvent, type HygVisit } from "../lib/reappointment";

/*
 * Hygiene reappointment data. Hygiene work = the codes of recall types that
 * send reminders (cleaning, perio maintenance); a hygiene appointment is one
 * booked for such a recall, with a hygienist, or with that work attached.
 */

type Rows = Record<string, unknown>[];
const rows = async (db: AnyDb, q: SQL) => (await db.execute(q)).rows as Rows;

/** SQL predicate: appointment `a` (joined to its provider as `pv`) is a hygiene visit. */
const isHygieneAppt = (P: number) => sql`(
  a.recall_type_id in (select id from recall_types where practice_id = ${P} and remind)
  or pv.kind = 'hygienist'
  or exists (select 1 from chart_entries ce join procedure_codes pc on pc.id = ce.procedure_code_id
    where ce.appointment_id = a.id and pc.code in (select jsonb_array_elements_text(codes) from recall_types where practice_id = ${P} and remind)))`;

const hygieneCodes = (P: number) => sql`(select jsonb_array_elements_text(codes) from recall_types where practice_id = ${P} and remind)`;

async function practiceTz(db: AnyDb, P: number) {
  const [r] = await rows(db, sql`select timezone from practices where id = ${P}`);
  return (r?.timezone as string) ?? "America/New_York";
}

/** Hygiene visits from `from` to `to`: finished hygiene appointments and days hygiene work was completed, one per patient per day. */
export async function hygieneVisits(db: AnyDb, P: number, from: string, to: string, today: string): Promise<HygVisit[]> {
  const appts = await rows(
    db,
    sql`select a.id, a.patient_id, a.date::text date, a.provider_id, a.status::text status, a.start_min
      from appointments a join providers pv on pv.id = a.provider_id
      where a.practice_id = ${P} and a.date between ${from} and ${to}
        and (a.status = 'complete' or (a.date = ${today} and a.status in ('arrived', 'seated')))
        and ${isHygieneAppt(P)}
      order by a.date, a.start_min`,
  );
  const procs = await rows(
    db,
    sql`select ce.patient_id, ce.completed_on::text date, min(ce.provider_id) provider_id, min(ce.appointment_id) appointment_id
      from chart_entries ce join procedure_codes pc on pc.id = ce.procedure_code_id
      where ce.practice_id = ${P} and ce.status = 'completed' and ce.completed_on between ${from} and ${to} and pc.code in ${hygieneCodes(P)}
      group by ce.patient_id, ce.completed_on`,
  );
  const out = new Map<string, HygVisit>();
  for (const a of appts) {
    const key = `${a.patient_id}|${a.date}`;
    if (out.has(key)) continue;
    out.set(key, { patientId: a.patient_id as number, date: a.date as string, providerId: a.provider_id as number, appointmentId: a.id as number, inOffice: a.status !== "complete" });
  }
  for (const p of procs) {
    const key = `${p.patient_id}|${p.date}`;
    if (out.has(key)) continue;
    out.set(key, { patientId: p.patient_id as number, date: p.date as string, providerId: (p.provider_id as number | null) ?? null, appointmentId: (p.appointment_id as number | null) ?? null, inOffice: false });
  }
  return [...out.values()].sort((a, b) => a.date.localeCompare(b.date) || a.patientId - b.patientId);
}

/** Every hygiene appointment (any status) and hygiene work day after `after` for these patients. */
export async function hygieneEvents(db: AnyDb, P: number, patientIds: number[], after: string): Promise<Map<number, HygEvent[]>> {
  const by = new Map<number, HygEvent[]>();
  if (!patientIds.length) return by;
  const tz = await practiceTz(db, P);
  const ids = sql.join(patientIds.map((id) => sql`${id}`), sql`, `);
  const appts = await rows(
    db,
    sql`select a.id, a.patient_id, a.date::text date, a.start_min, a.status::text status, (a.created_at at time zone ${tz})::date::text created_day
      from appointments a join providers pv on pv.id = a.provider_id
      where a.practice_id = ${P} and a.patient_id in (${ids}) and a.date > ${after} and ${isHygieneAppt(P)}`,
  );
  const procs = await rows(
    db,
    sql`select distinct ce.patient_id, ce.completed_on::text date
      from chart_entries ce join procedure_codes pc on pc.id = ce.procedure_code_id
      where ce.practice_id = ${P} and ce.patient_id in (${ids}) and ce.status = 'completed' and ce.completed_on > ${after} and pc.code in ${hygieneCodes(P)}`,
  );
  const push = (pid: number, e: HygEvent) => by.set(pid, [...(by.get(pid) ?? []), e]);
  const seen = new Set<string>();
  for (const a of appts) {
    push(a.patient_id as number, { appointmentId: a.id as number, date: a.date as string, startMin: a.start_min as number, status: a.status as string, createdDay: a.created_day as string });
    if (a.status === "complete") seen.add(`${a.patient_id}|${a.date}`);
  }
  for (const p of procs) {
    if (seen.has(`${p.patient_id}|${p.date}`)) continue;
    push(p.patient_id as number, { appointmentId: null, date: p.date as string, startMin: null, status: "complete", createdDay: null });
  }
  return by;
}

export type CallRow = ClassifiedVisit & {
  name: string;
  chartNo: string;
  phone: string | null;
  patientStatus: string;
  recall: { recallTypeId: number; typeName: string; due: string; lastContactAt: number | null; lastContactOutcome: string | null; attempts90: number } | null;
};

/** The report: every hygiene visit in the period, classified, plus who left without a next visit and still has none. */
export async function reappointmentReport(db: AnyDb, P: number, from: string, to: string, today: string) {
  const visits = await hygieneVisits(db, P, from, to, today);
  const ids = [...new Set(visits.map((v) => v.patientId))];
  const events = await hygieneEvents(db, P, ids, from);
  const classified = visits.map((v) => classifyVisit(v, events.get(v.patientId) ?? []));
  const call = toCall(classified);
  const callIds = call.map((c) => c.patientId);
  const people = ids.length
    ? await rows(db, sql`select id, chart_no, first_name || ' ' || last_name as name, phone, status::text status from patients where id in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`)
    : [];
  const who = new Map(people.map((p) => [p.id as number, p]));
  const names = Object.fromEntries(people.map((p) => [p.id as number, p.name as string])) as Record<number, string>;
  // the patient's hygiene recall (the one that sends reminders), soonest due first
  const recalls = callIds.length ? (await loadRecallRows(db, P, today)).filter((r) => r.remind && callIds.includes(r.patientId)).sort((a, b) => a.due.localeCompare(b.due)) : [];
  const recallOf = new Map<number, (typeof recalls)[number]>();
  for (const r of recalls) if (!recallOf.has(r.patientId)) recallOf.set(r.patientId, r);
  const callRows: CallRow[] = call.map((c) => {
    const p = who.get(c.patientId);
    const r = recallOf.get(c.patientId);
    return {
      ...c,
      name: (p?.name as string) ?? "?",
      chartNo: (p?.chart_no as string) ?? "",
      phone: (p?.phone as string | null) ?? null,
      patientStatus: (p?.status as string) ?? "active",
      recall: r ? { recallTypeId: r.recallTypeId, typeName: r.typeName, due: r.due, lastContactAt: r.lastContactAt, lastContactOutcome: r.lastContactOutcome, attempts90: r.attempts90 } : null,
    };
  });
  return { visits: classified, call: callRows, names };
}

/**
 * For the schedule: each hygiene appointment's next hygiene visit (or null
 * when nothing is booked after it). Appointments that aren't hygiene are left out.
 */
export async function nextHygieneFor(db: AnyDb, P: number, appts: { id: number; patientId: number; date: string }[]): Promise<Record<number, { date: string; startMin: number | null } | null>> {
  if (!appts.length) return {};
  const hyg = await rows(
    db,
    sql`select a.id from appointments a join providers pv on pv.id = a.provider_id
      where a.practice_id = ${P} and a.id in (${sql.join(appts.map((a) => sql`${a.id}`), sql`, `)}) and a.status not in ('cancelled', 'broken') and ${isHygieneAppt(P)}`,
  );
  const hygIds = new Set(hyg.map((h) => h.id as number));
  const list = appts.filter((a) => hygIds.has(a.id));
  if (!list.length) return {};
  const earliest = list.reduce((m, a) => (a.date < m ? a.date : m), list[0].date);
  const events = await hygieneEvents(db, P, [...new Set(list.map((a) => a.patientId))], earliest);
  const out: Record<number, { date: string; startMin: number | null } | null> = {};
  for (const a of list) {
    const c = classifyVisit({ patientId: a.patientId, date: a.date, providerId: null, appointmentId: a.id, inOffice: false }, events.get(a.patientId) ?? []);
    out[a.id] = c.next && { date: c.next.date, startMin: c.next.startMin };
  }
  return out;
}
