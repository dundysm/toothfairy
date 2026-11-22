import { and, eq, inArray, sql } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import * as s from "./schema";
import { computeDue, type DueSource } from "../lib/recall";

/*
 * Recall plumbing shared by the app, the reminder job and the seed. Takes a
 * db handle (not a request context) so it also runs outside a request.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyDb = PgDatabase<any, typeof s>;

type TypeSeed = Omit<typeof s.recallTypes.$inferInsert, "practiceId" | "replacesTypeId"> & { replaces?: string };

export const DEFAULT_RECALL_TYPES: TypeSeed[] = [
  { name: "Cleaning & exam", intervalMonths: 6, codes: ["D1110", "D1120"], minutes: 60, reason: "Recall: exam, prophy", sort: 1 },
  { name: "Perio maintenance", intervalMonths: 3, codes: ["D4910", "D4341", "D4342"], minutes: 60, reason: "Perio maintenance", sort: 2, replaces: "Cleaning & exam" },
  { name: "Bitewing x-rays", intervalMonths: 12, codes: ["D0272", "D0274", "D0210"], minutes: 10, reason: "BWX", remind: false, sort: 3 },
  { name: "Full-mouth / pano x-rays", intervalMonths: 60, codes: ["D0210", "D0330"], minutes: 20, reason: "FMX", remind: false, sort: 4 },
];

export const DEFAULT_REMINDER_RULES: Omit<typeof s.reminderRules.$inferInsert, "practiceId">[] = [
  {
    kind: "appointment",
    name: "2 days before",
    leadHours: 48,
    channel: "preferred",
    smsBody: "{first_name}, see you {date} at {time} at {practice}. Confirm: {confirm_link} To change: {practice_phone}",
    emailSubject: "Your appointment on {date} at {time}",
    emailBody: "Hi {first_name},\n\nThis is a reminder of your appointment at {practice} on {date} at {time} with {provider}.\n\nPlease confirm here: {confirm_link}\n\nNeed to reschedule? Call us at {practice_phone}.\n\nSee you soon,\n{practice}",
    sort: 1,
  },
  {
    kind: "appointment",
    name: "Same day, 2 hours before",
    leadHours: 2,
    channel: "sms",
    smsBody: "Reminder from {practice}: see you today at {time}. Running late? Call {practice_phone}.",
    emailSubject: "See you today at {time}",
    emailBody: "Hi {first_name},\n\nSee you today at {time} at {practice}.\n\nRunning late? Call {practice_phone}.",
    sort: 2,
  },
  {
    kind: "recall",
    name: "2 weeks before due",
    leadDays: 14,
    channel: "preferred",
    smsBody: "Hi {first_name}, it's almost time for your {recall} at {practice} (due {due_date}). Call {practice_phone} to book. Reply STOP to opt out.",
    emailSubject: "Time to book your {recall}",
    emailBody: "Hi {first_name},\n\nYour {recall} at {practice} is due on {due_date}. Call us at {practice_phone} and we'll find a time that works.\n\nThank you,\n{practice}",
    sort: 3,
  },
  {
    kind: "recall",
    name: "1 month overdue",
    leadDays: -30,
    channel: "preferred",
    smsBody: "Hi {first_name}, we miss you at {practice}! Your {recall} was due {due_date}. Call {practice_phone} to book. Reply STOP to opt out.",
    emailSubject: "We miss you — your {recall} is overdue",
    emailBody: "Hi {first_name},\n\nYour {recall} was due on {due_date}. Regular visits catch small problems before they become big ones. Call us at {practice_phone} to book.\n\nThank you,\n{practice}",
    sort: 4,
  },
];

/** Give a practice the standard recall types and reminder rules the first time it needs them. Types are never deleted, only switched off, so "none" means "never set up". */
export async function ensureRecallDefaults(db: AnyDb, practiceId: number) {
  const [anyType] = await db.select({ id: s.recallTypes.id }).from(s.recallTypes).where(eq(s.recallTypes.practiceId, practiceId)).limit(1);
  if (!anyType) {
    // keep only codes the practice has (a full CDT library has them all; a trimmed one may not)
    const have = new Set((await db.select({ code: s.procedureCodes.code }).from(s.procedureCodes).where(eq(s.procedureCodes.practiceId, practiceId))).map((c) => c.code));
    const ids = new Map<string, number>();
    for (const { replaces, ...t } of DEFAULT_RECALL_TYPES) {
      const codes = have.size ? (t.codes ?? []).filter((c) => have.has(c)) : t.codes;
      const [row] = await db
        .insert(s.recallTypes)
        .values({ ...t, codes, practiceId, replacesTypeId: replaces ? ids.get(replaces) : null })
        .returning({ id: s.recallTypes.id });
      ids.set(t.name, row.id);
    }
    const [anyRule] = await db.select({ id: s.reminderRules.id }).from(s.reminderRules).where(eq(s.reminderRules.practiceId, practiceId)).limit(1);
    if (!anyRule) await db.insert(s.reminderRules).values(DEFAULT_REMINDER_RULES.map((r) => ({ ...r, practiceId })));
  }
}

/**
 * Put patients on the recalls their completed work implies (completing a
 * prophy starts "Cleaning & exam"). A type that replaces another (perio
 * maintenance) switches the old one off. Existing assignments are left alone.
 */
export async function syncRecalls(db: AnyDb, practiceId: number, patientIds: number[], today: string) {
  if (!patientIds.length) return 0;
  await ensureRecallDefaults(db, practiceId);
  const types = await db
    .select()
    .from(s.recallTypes)
    .where(and(eq(s.recallTypes.practiceId, practiceId), eq(s.recallTypes.active, true), eq(s.recallTypes.autoAssign, true)));
  if (!types.length) return 0;
  const done = await db
    .selectDistinct({ patientId: s.chartEntries.patientId, code: s.procedureCodes.code })
    .from(s.chartEntries)
    .innerJoin(s.procedureCodes, eq(s.procedureCodes.id, s.chartEntries.procedureCodeId))
    .where(and(eq(s.chartEntries.practiceId, practiceId), eq(s.chartEntries.status, "completed"), inArray(s.chartEntries.patientId, patientIds)));
  const existing = await db
    .select()
    .from(s.patientRecalls)
    .where(and(eq(s.patientRecalls.practiceId, practiceId), inArray(s.patientRecalls.patientId, patientIds)));
  let added = 0;
  for (const pid of new Set(patientIds)) {
    const codes = new Set(done.filter((d) => d.patientId === pid).map((d) => d.code));
    const mine = existing.filter((e) => e.patientId === pid);
    for (const t of types) {
      if (!t.codes.some((c) => codes.has(c)) || mine.some((e) => e.recallTypeId === t.id)) continue;
      await db.insert(s.patientRecalls).values({ practiceId, patientId: pid, recallTypeId: t.id, assignedOn: today });
      added++;
      if (t.replacesTypeId) {
        await db
          .update(s.patientRecalls)
          .set({ active: false, inactiveReason: `Moved to ${t.name}` })
          .where(and(eq(s.patientRecalls.patientId, pid), eq(s.patientRecalls.recallTypeId, t.replacesTypeId), eq(s.patientRecalls.active, true)));
      }
    }
  }
  return added;
}

export type RecallRow = {
  id: number;
  patientId: number;
  recallTypeId: number;
  active: boolean;
  inactiveReason: string | null;
  dueOverride: string | null;
  overrideSetOn: string | null;
  note: string | null;
  assignedOn: string;
  typeName: string;
  intervalMonths: number;
  minutes: number;
  reason: string | null;
  remind: boolean;
  typeActive: boolean;
  typeSort: number;
  chartNo: string;
  firstName: string;
  lastName: string;
  preferredName: string | null;
  birthDate: string | null;
  phone: string | null;
  email: string | null;
  textOk: boolean;
  emailOk: boolean;
  contactPref: "text" | "email" | "phone" | null;
  patientStatus: string;
  guarantorId: number | null;
  primaryProviderId: number | null;
  guarantorPhone: string | null;
  guarantorEmail: string | null;
  lastDone: string | null;
  bookedId: number | null;
  bookedDate: string | null;
  bookedStart: number | null;
  nextApptDate: string | null;
  lastContactAt: number | null; // epoch ms
  lastContactChannel: string | null;
  lastContactOutcome: string | null;
  lastContactPurpose: string | null;
  attempts90: number;
  due: string;
  dueSource: DueSource;
};

/**
 * Patients on recall with everything the recall list and the reminder job
 * need: last qualifying visit, any appointment booked for it, last contact.
 * Due dates are computed here from that history (see computeDue).
 */
export async function loadRecallRows(
  db: AnyDb,
  practiceId: number,
  today: string,
  opts: { patientId?: number; includeInactive?: boolean } = {},
): Promise<RecallRow[]> {
  const res = await db.execute(sql`
    select pr.id, pr.patient_id, pr.recall_type_id, pr.active, pr.inactive_reason,
      pr.due_override::text due_override, pr.override_set_on::text override_set_on, pr.note, pr.assigned_on::text assigned_on,
      rt.name type_name, rt.interval_months, rt.minutes, rt.reason, rt.remind, rt.active type_active, rt.sort type_sort,
      p.chart_no, p.first_name, p.last_name, p.preferred_name, p.birth_date::text birth_date, p.phone, p.email,
      p.text_ok, p.email_ok, p.contact_pref, p.status::text patient_status, p.guarantor_id, p.primary_provider_id,
      g.phone guarantor_phone, g.email guarantor_email,
      (select max(ce.completed_on)::text from chart_entries ce join procedure_codes pc on pc.id = ce.procedure_code_id
        where ce.patient_id = pr.patient_id and ce.status = 'completed'
          and pc.code in (select jsonb_array_elements_text(rt.codes))) last_done,
      b.id booked_id, b.date::text booked_date, b.start_min booked_start,
      (select min(a2.date)::text from appointments a2 where a2.patient_id = pr.patient_id
        and a2.status in ('scheduled','confirmed') and a2.date >= ${today}) next_appt_date,
      c.at last_contact_at, c.channel::text last_contact_channel, c.outcome last_contact_outcome, c.purpose::text last_contact_purpose,
      (select count(*)::int from communications c2 where c2.patient_id = pr.patient_id
        and c2.purpose in ('recall_reminder','manual') and (c2.recall_type_id = pr.recall_type_id or c2.recall_type_id is null)
        and c2.created_at > now() - interval '90 days') attempts90
    from patient_recalls pr
    join recall_types rt on rt.id = pr.recall_type_id
    join patients p on p.id = pr.patient_id
    left join patients g on g.id = p.guarantor_id
    left join lateral (
      select a.id, a.date, a.start_min from appointments a
      where a.patient_id = pr.patient_id and a.recall_type_id = pr.recall_type_id
        and a.status in ('scheduled','confirmed','arrived','seated') and a.date >= ${today}
      order by a.date, a.start_min limit 1) b on true
    left join lateral (
      select (extract(epoch from c.created_at) * 1000)::float8 at, c.channel, c.outcome, c.purpose from communications c
      where c.patient_id = pr.patient_id and c.purpose in ('recall_reminder','manual')
        and (c.recall_type_id = pr.recall_type_id or c.recall_type_id is null)
      order by c.created_at desc limit 1) c on true
    where pr.practice_id = ${practiceId}
      ${opts.patientId ? sql`and pr.patient_id = ${opts.patientId}` : sql``}
      ${opts.includeInactive ? sql`` : sql`and pr.active and rt.active and p.status = 'active'`}
  `);
  return (res.rows as Record<string, unknown>[]).map((r) => {
    const row = {
      id: r.id as number,
      patientId: r.patient_id as number,
      recallTypeId: r.recall_type_id as number,
      active: r.active as boolean,
      inactiveReason: r.inactive_reason as string | null,
      dueOverride: r.due_override as string | null,
      overrideSetOn: r.override_set_on as string | null,
      note: r.note as string | null,
      assignedOn: r.assigned_on as string,
      typeName: r.type_name as string,
      intervalMonths: r.interval_months as number,
      minutes: r.minutes as number,
      reason: r.reason as string | null,
      remind: r.remind as boolean,
      typeActive: r.type_active as boolean,
      typeSort: r.type_sort as number,
      chartNo: r.chart_no as string,
      firstName: r.first_name as string,
      lastName: r.last_name as string,
      preferredName: r.preferred_name as string | null,
      birthDate: r.birth_date as string | null,
      phone: r.phone as string | null,
      email: r.email as string | null,
      textOk: r.text_ok as boolean,
      emailOk: r.email_ok as boolean,
      contactPref: r.contact_pref as RecallRow["contactPref"],
      patientStatus: r.patient_status as string,
      guarantorId: r.guarantor_id as number | null,
      primaryProviderId: r.primary_provider_id as number | null,
      guarantorPhone: r.guarantor_phone as string | null,
      guarantorEmail: r.guarantor_email as string | null,
      lastDone: r.last_done as string | null,
      bookedId: r.booked_id as number | null,
      bookedDate: r.booked_date as string | null,
      bookedStart: r.booked_start as number | null,
      nextApptDate: r.next_appt_date as string | null,
      lastContactAt: r.last_contact_at == null ? null : Number(r.last_contact_at),
      lastContactChannel: r.last_contact_channel as string | null,
      lastContactOutcome: r.last_contact_outcome as string | null,
      lastContactPurpose: r.last_contact_purpose as string | null,
      attempts90: Number(r.attempts90 ?? 0),
    };
    const { due, source } = computeDue(row);
    return { ...row, due, dueSource: source };
  });
}
