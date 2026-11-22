import { createHash, randomBytes } from "node:crypto";
import { and, asc, eq, gte, inArray, lte } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import * as s from "../db/schema";
import { ensureRecallDefaults, loadRecallRows, type AnyDb } from "../db/recall-setup";
import { addDays, formatDate, localClock, minToLabel } from "../lib/dates";
import {
  appointmentRuleToSend,
  friendlyDate,
  inQuietHours,
  minutesUntil,
  recallRuleFires,
  renderTemplate,
  resolveChannel,
  type TemplateVars,
} from "../lib/recall";
import { getTransport, type OutgoingMessage } from "./transport";

/*
 * The reminder job. Safe to run as often as you like (every 15 minutes is
 * typical): each reminder is recorded in `communications`, and a rule never
 * sends twice for the same appointment / recall due date. Runs from the
 * Reminders screen ("Run now") and from POST /api/reminders/run (cron).
 */

type Practice = typeof s.practices.$inferSelect;

export type RunSummary = {
  at: string;
  quiet: boolean; // outside sending hours: nothing went out
  sent: number;
  failed: number;
  skipped: Record<string, number>;
};

export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

function providerName(p: { kind: string; firstName: string; lastName: string } | null) {
  if (!p) return "our team";
  return p.kind === "dentist" ? `Dr. ${p.lastName}` : `${p.firstName} ${p.lastName}`;
}

async function practicePhone(db: AnyDb, practice: Practice) {
  if (practice.phone) return practice.phone;
  const [loc] = await db.select({ phone: s.locations.phone }).from(s.locations).where(eq(s.locations.practiceId, practice.id)).orderBy(asc(s.locations.id)).limit(1);
  return loc?.phone ?? "the office";
}

/** Record a message, hand it to the transport, and store the outcome. */
export async function deliver(
  db: AnyDb,
  row: Omit<typeof s.communications.$inferInsert, "status" | "toAddress" | "subject" | "body" | "channel" | "direction">,
  msg: OutgoingMessage,
) {
  const [c] = await db
    .insert(s.communications)
    .values({ ...row, channel: msg.channel, direction: "out", status: "queued", toAddress: msg.to, subject: msg.channel === "email" ? msg.subject : null, body: msg.body })
    .returning({ id: s.communications.id });
  const r = await getTransport().send(msg);
  await db
    .update(s.communications)
    .set(r.ok ? { status: "sent", transport: r.transport, sentAt: new Date() } : { status: "failed", transport: r.transport, error: r.error })
    .where(eq(s.communications.id, c.id));
  return { id: c.id, ok: r.ok, error: r.ok ? null : r.error };
}

export async function runReminders(db: AnyDb, practice: Practice, opts: { now?: Date; baseUrl: string }): Promise<RunSummary> {
  const now = opts.now ?? new Date();
  const { date: today, minutes: nowMin } = localClock(now, practice.timezone);
  const summary: RunSummary = { at: now.toISOString(), quiet: false, sent: 0, failed: 0, skipped: {} };
  const skip = (why: string) => (summary.skipped[why] = (summary.skipped[why] ?? 0) + 1);
  await ensureRecallDefaults(db, practice.id);

  if (inQuietHours(nowMin)) {
    summary.quiet = true;
    await db.update(s.practices).set({ remindersRunAt: now }).where(eq(s.practices.id, practice.id));
    return summary;
  }

  const rules = await db
    .select()
    .from(s.reminderRules)
    .where(and(eq(s.reminderRules.practiceId, practice.id), eq(s.reminderRules.active, true)))
    .orderBy(asc(s.reminderRules.sort));
  const base: TemplateVars = { practice: practice.name, practice_phone: await practicePhone(db, practice) };

  // ---- appointment reminders
  const apptRules = rules.filter((r) => r.kind === "appointment" && r.leadHours && r.leadHours > 0).map((r) => ({ ...r, leadHours: r.leadHours! }));
  if (apptRules.length) {
    const maxLead = Math.max(...apptRules.map((r) => r.leadHours));
    const g = alias(s.patients, "g");
    const appts = await db
      .select({ appt: s.appointments, patient: s.patients, gPhone: g.phone, gEmail: g.email, provider: s.providers })
      .from(s.appointments)
      .innerJoin(s.patients, eq(s.patients.id, s.appointments.patientId))
      .leftJoin(g, eq(g.id, s.patients.guarantorId))
      .leftJoin(s.providers, eq(s.providers.id, s.appointments.providerId))
      .where(
        and(
          eq(s.appointments.practiceId, practice.id),
          gte(s.appointments.date, today),
          lte(s.appointments.date, addDays(today, Math.ceil(maxLead / 24) + 1)),
          inArray(s.appointments.status, ["scheduled", "confirmed"]),
          eq(s.appointments.pendingApproval, false), // online requests aren't confirmed by the practice yet
        ),
      );
    const sent = appts.length
      ? await db
          .select({ appointmentId: s.communications.appointmentId, ruleId: s.communications.ruleId })
          .from(s.communications)
          .where(and(inArray(s.communications.appointmentId, appts.map((a) => a.appt.id)), eq(s.communications.purpose, "appointment_reminder")))
      : [];
    for (const { appt, patient, gPhone, gEmail, provider } of appts) {
      const done = new Set(sent.filter((x) => x.appointmentId === appt.id && x.ruleId).map((x) => x.ruleId!));
      const ruleId = appointmentRuleToSend(apptRules, minutesUntil(today, nowMin, appt.date, appt.startMin), done);
      if (!ruleId) continue;
      const rule = apptRules.find((r) => r.id === ruleId)!;
      if (patient.status !== "active") { skip("patient inactive"); continue; }
      const ch = resolveChannel(rule.channel, { ...patient, phone: patient.phone ?? gPhone, email: patient.email ?? gEmail });
      if (!ch.channel) { skip(ch.reason); continue; }
      const token = randomBytes(16).toString("base64url");
      const vars: TemplateVars = {
        ...base,
        first_name: patient.preferredName ?? patient.firstName,
        patient: `${patient.firstName} ${patient.lastName}`,
        date: friendlyDate(appt.date),
        time: minToLabel(appt.startMin),
        provider: providerName(provider),
        confirm_link: `${opts.baseUrl.replace(/\/$/, "")}/c/${token}`,
      };
      const msg: OutgoingMessage =
        ch.channel === "sms"
          ? { channel: "sms", to: ch.to, body: renderTemplate(rule.smsBody, vars) }
          : { channel: "email", to: ch.to, subject: renderTemplate(rule.emailSubject, vars), body: renderTemplate(rule.emailBody, vars) };
      const r = await deliver(db, { practiceId: practice.id, patientId: patient.id, purpose: "appointment_reminder", appointmentId: appt.id, ruleId, tokenHash: hashToken(token) }, msg);
      if (r.ok) summary.sent++;
      else summary.failed++;
    }
  }

  // ---- recall reminders: one per patient per run, about their most overdue recall
  const recallRules = rules.filter((r) => r.kind === "recall" && r.leadDays != null);
  if (recallRules.length) {
    const rows = (await loadRecallRows(db, practice.id, today)).filter((r) => r.remind);
    const prior = await db
      .select({ patientId: s.communications.patientId, recallTypeId: s.communications.recallTypeId, ruleId: s.communications.ruleId, recallDue: s.communications.recallDue })
      .from(s.communications)
      .where(and(eq(s.communications.practiceId, practice.id), eq(s.communications.purpose, "recall_reminder")));
    const already = new Set(prior.map((p) => `${p.patientId}:${p.recallTypeId}:${p.ruleId}:${p.recallDue}`));
    const weekAgo = now.getTime() - 7 * 86_400_000;
    const byPatient = new Map<number, { row: (typeof rows)[number]; rule: (typeof recallRules)[number] }>();
    for (const row of rows.sort((a, b) => a.due.localeCompare(b.due))) {
      if (byPatient.has(row.patientId)) continue;
      const rule = recallRules
        .filter((r) => recallRuleFires(today, row.due, r.leadDays!) && !already.has(`${row.patientId}:${row.recallTypeId}:${r.id}:${row.due}`))
        .sort((a, b) => a.leadDays! - b.leadDays!)[0]; // the latest-stage notice that applies
      if (!rule) continue;
      if (row.bookedId || row.nextApptDate) { skip("already booked"); continue; }
      if (row.lastContactAt && row.lastContactAt > weekAgo) { skip("contacted this week"); continue; }
      byPatient.set(row.patientId, { row, rule });
    }
    for (const { row, rule } of byPatient.values()) {
      const ch = resolveChannel(rule.channel, { ...row, phone: row.phone ?? row.guarantorPhone, email: row.email ?? row.guarantorEmail });
      if (!ch.channel) { skip(ch.reason); continue; }
      const vars: TemplateVars = {
        ...base,
        first_name: row.preferredName ?? row.firstName,
        patient: `${row.firstName} ${row.lastName}`,
        recall: row.typeName.toLowerCase(),
        due_date: formatDate(row.due, { year: undefined }),
      };
      const msg: OutgoingMessage =
        ch.channel === "sms"
          ? { channel: "sms", to: ch.to, body: renderTemplate(rule.smsBody, vars) }
          : { channel: "email", to: ch.to, subject: renderTemplate(rule.emailSubject, vars), body: renderTemplate(rule.emailBody, vars) };
      const r = await deliver(db, { practiceId: practice.id, patientId: row.patientId, purpose: "recall_reminder", recallTypeId: row.recallTypeId, recallDue: row.due, ruleId: rule.id }, msg);
      if (r.ok) summary.sent++;
      else summary.failed++;
    }
  }

  await db.update(s.practices).set({ remindersRunAt: now }).where(eq(s.practices.id, practice.id));
  return summary;
}
