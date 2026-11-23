import { createHash, randomBytes } from "node:crypto";
import { and, asc, eq, gte, sql } from "drizzle-orm";
import * as s from "./schema";
import type { AnyDb } from "./recall-setup";
import { deliver } from "../jobs/deliver";
import { receiveText } from "../jobs/inbound";
import { addDays, minToLabel } from "../lib/dates";
import { friendlyDate, toE164 } from "../lib/recall";
import { DEFAULT_AFTER_HOURS_REPLY } from "../lib/texting";

/**
 * Demo text conversations: a "C" that confirmed a visit, questions waiting for
 * a reply, an unknown number after hours, a STOP, and one answered and closed.
 * Runs once (marker: audit action seed-texting). Dev only.
 */
export async function seedTexting(db: AnyDb, P: number, today: string) {
  const [done] = await db.select({ id: s.auditEvents.id }).from(s.auditEvents).where(and(eq(s.auditEvents.practiceId, P), eq(s.auditEvents.action, "seed-texting"))).limit(1);
  if (done) return;
  const [before] = await db.select().from(s.practices).where(eq(s.practices.id, P));
  if (!before.smsNumber) {
    await db
      .update(s.practices)
      .set({ smsNumber: "+19195550100", smsAfterHoursReply: before.smsAfterHoursReply ?? DEFAULT_AFTER_HOURS_REPLY })
      .where(eq(s.practices.id, P));
  }
  const [p] = await db.select().from(s.practices).where(eq(s.practices.id, P));
  const [front] = await db.select().from(s.users).where(and(eq(s.users.practiceId, P), eq(s.users.email, "frontdesk@demo.test")));
  const [apptRule] = await db.select().from(s.reminderRules).where(and(eq(s.reminderRules.practiceId, P), eq(s.reminderRules.kind, "appointment"))).orderBy(asc(s.reminderRules.sort)).limit(1);
  const [recallRule] = await db.select().from(s.reminderRules).where(and(eq(s.reminderRules.practiceId, P), eq(s.reminderRules.kind, "recall"))).orderBy(asc(s.reminderRules.sort)).limit(1);
  const officePhone = p.phone ?? "the office";
  // demo clock times are Eastern standard time
  const at = (dayOffset: number, hhmm: string) => new Date(`${addDays(today, dayOffset)}T${hhmm}:00-05:00`);

  const pts = await db
    .select()
    .from(s.patients)
    .where(and(eq(s.patients.practiceId, P), eq(s.patients.status, "active"), eq(s.patients.textOk, true), sql`${s.patients.phone} is not null`))
    .orderBy(asc(s.patients.id));
  const textable = pts.filter((x) => toE164(x.phone));
  // one demo story per number (families share phones); numbers with no texts yet first, so the
  // backdated stories don't interleave with reminders already sent from this database
  const used = new Set<string>();
  const texted = new Set((await db.select({ phone: s.smsConversations.phone }).from(s.smsConversations).where(eq(s.smsConversations.practiceId, P))).map((c) => c.phone));
  const take = (pred: (x: (typeof textable)[number]) => boolean) => {
    const free = (q: (typeof textable)[number]) => pred(q) && !used.has(toE164(q.phone)!);
    const x = textable.find((q) => free(q) && !texted.has(toE164(q.phone)!)) ?? textable.find(free);
    if (x) used.add(toE164(x.phone)!);
    return x;
  };
  const upcoming = await db
    .select()
    .from(s.appointments)
    .where(and(eq(s.appointments.practiceId, P), gte(s.appointments.date, addDays(today, 1)), eq(s.appointments.status, "scheduled"), eq(s.appointments.pendingApproval, false)))
    .orderBy(asc(s.appointments.date), asc(s.appointments.startMin));
  const fresh = (a: { patientId: number }) => {
    const pt = textable.find((x) => x.id === a.patientId);
    return pt && !texted.has(toE164(pt.phone)!) ? 0 : 1;
  };
  upcoming.sort((x, y) => fresh(x) - fresh(y)); // stable: still by date within each group
  const first = (x: { preferredName: string | null; firstName: string }) => x.preferredName ?? x.firstName;
  const base = (process.env.TOOTHFAIRY_PUBLIC_URL ?? "http://localhost:3100").replace(/\/$/, "");
  const remind = (pt: (typeof textable)[number], appt: (typeof upcoming)[number], when: Date) => {
    const token = randomBytes(16).toString("base64url");
    return deliver(
      db,
      { practiceId: P, patientId: pt.id, purpose: "appointment_reminder", appointmentId: appt.id, ruleId: apptRule?.id ?? null, tokenHash: createHash("sha256").update(token).digest("hex") },
      { channel: "sms", to: toE164(pt.phone)!, body: `${first(pt)}, see you ${friendlyDate(appt.date)} at ${minToLabel(appt.startMin)} at ${p.name}. Confirm: ${base}/c/${token} To change: ${officePhone}` },
      { now: when },
    );
  };
  const recallText = (pt: (typeof textable)[number], body: string, when: Date) =>
    deliver(db, { practiceId: P, patientId: pt.id, purpose: "recall_reminder", ruleId: recallRule?.id ?? null }, { channel: "sms", to: toE164(pt.phone)!, body }, { now: when });

  // 1) reminder yesterday evening, "C" twenty minutes later: confirmed without anyone lifting a finger
  let a1: (typeof upcoming)[number] | undefined;
  for (const a of upcoming) {
    const pt = take((x) => x.id === a.patientId);
    if (pt) {
      a1 = a;
      await remind(pt, a, at(-1, "18:00"));
      await receiveText(db, p, { from: pt.phone!, body: "C", now: at(-1, "18:20") });
      break;
    }
  }
  // 2) reminder, then a question: waiting for a reply
  for (const a of upcoming) {
    if (a.id === a1?.id) continue;
    const pt = take((x) => x.id === a.patientId);
    if (pt) {
      await remind(pt, a, at(-1, "18:00"));
      await receiveText(db, p, { from: pt.phone!, body: `Hi! Is there anything later in the day? ${minToLabel(a.startMin)} is tough with work this week.`, now: at(0, "07:42") });
      break;
    }
  }
  // 3) recall reminder, then an insurance question
  const r3 = take(() => true);
  if (r3) {
    await recallText(r3, `Hi ${first(r3)}, it's almost time for your cleaning & exam at ${p.name}. Call ${officePhone} to book. Reply STOP to opt out.`, at(-3, "10:00"));
    await receiveText(db, p, { from: r3.phone!, body: "I switched jobs. Do you take Delta Dental PPO? If so I'll book.", now: at(0, "08:15") });
  }
  // 4) a number we don't know, after hours (gets the auto-reply)
  await receiveText(db, p, { from: "+19195550148", body: "Hi, we just moved to the area. Are you taking new patients? Two kids, 6 and 9.", now: at(-1, "21:40") });
  // 5) STOP in answer to a recall reminder
  const r5 = take(() => true);
  if (r5) {
    // nothing may follow a STOP, so the story starts after anything this number already has
    const [prior] = await db.select({ at: s.smsConversations.lastMessageAt }).from(s.smsConversations).where(and(eq(s.smsConversations.practiceId, P), eq(s.smsConversations.phone, toE164(r5.phone)!)));
    const start = prior?.at && prior.at >= at(-5, "10:00") ? new Date(prior.at.getTime() + 20 * 60_000) : at(-5, "10:00");
    await recallText(r5, `Hi ${first(r5)}, we miss you at ${p.name}! Your cleaning & exam is overdue. Call ${officePhone} to book. Reply STOP to opt out.`, start);
    await receiveText(db, p, { from: r5.phone!, body: "STOP", now: new Date(start.getTime() + 7 * 60_000) });
  }
  // 6) running late: answered and closed
  const r6 = take(() => true);
  if (r6 && front) {
    const r = await receiveText(db, p, { from: r6.phone!, body: "Running about 10 min late, sorry!", now: at(-1, "13:52") });
    await deliver(db, { practiceId: P, patientId: r6.id, purpose: "manual", createdBy: front.id }, { channel: "sms", to: toE164(r6.phone)!, body: "No problem, see you soon!" }, { now: at(-1, "13:54") });
    if (!r.duplicate) await db.update(s.smsConversations).set({ status: "done", unread: 0 }).where(eq(s.smsConversations.id, r.conversationId));
  }
  await db.insert(s.auditEvents).values({ practiceId: P, userId: null, actor: "Demo seed", action: "seed-texting", entity: "practice", entityId: P, data: {} });
}
