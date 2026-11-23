"use server";

import { and, eq, inArray } from "drizzle-orm";
import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { schema as s } from "@/db";
import { loadRecallRows } from "@/db/recall-setup";
import { deliver, runReminders, type RunSummary } from "@/jobs/reminders";
import { formatDate, isISODate } from "@/lib/dates";
import { CONTACT_OUTCOMES, renderTemplate, resolveChannel, toE164, unknownTokens, type TemplateVars } from "@/lib/recall";
import { audit, requirePermission, type Ctx } from "@/lib/session";
import { publicBaseUrl } from "@/server/recall";

/*
 * Recall (continuing care), contact log, patient messages and reminder setup.
 * - Putting patients on / off recall and setting due dates: patients.edit
 * - Logging calls, sending messages, running reminders: schedule.edit
 * - Recall types and reminder rules: practice.manage
 */

export type RecallResult = { ok: true; id?: number; message?: string } | { ok: false; error: string };

const id = z.coerce.number().int().positive();

function fail(e: unknown): RecallResult {
  unstable_rethrow(e);
  if (e instanceof z.ZodError) return { ok: false, error: e.issues[0].message };
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

async function ownPatient(ctx: Ctx, patientId: number) {
  const [p] = await ctx.db.select().from(s.patients).where(and(eq(s.patients.practiceId, ctx.practiceId), eq(s.patients.id, patientId)));
  if (!p) throw new Error("Patient not found");
  return p;
}

async function ownType(ctx: Ctx, typeId: number) {
  const [t] = await ctx.db.select().from(s.recallTypes).where(and(eq(s.recallTypes.practiceId, ctx.practiceId), eq(s.recallTypes.id, typeId)));
  if (!t) throw new Error("Recall type not found");
  return t;
}

async function ownRecall(ctx: Ctx, recallId: number) {
  const [r] = await ctx.db.select().from(s.patientRecalls).where(and(eq(s.patientRecalls.practiceId, ctx.practiceId), eq(s.patientRecalls.id, recallId)));
  if (!r) throw new Error("Recall not found");
  return r;
}

// ---------------------------------------------------------------- patient recalls

export async function assignRecall(patientId: number, recallTypeId: number): Promise<RecallResult> {
  try {
    const ctx = await requirePermission("patients.edit");
    const p = await ownPatient(ctx, id.parse(patientId));
    const t = await ownType(ctx, id.parse(recallTypeId));
    const [existing] = await ctx.db.select().from(s.patientRecalls).where(and(eq(s.patientRecalls.patientId, p.id), eq(s.patientRecalls.recallTypeId, t.id)));
    if (existing?.active) throw new Error(`Already on ${t.name}`);
    let recallId: number;
    if (existing) {
      await ctx.db.update(s.patientRecalls).set({ active: true, inactiveReason: null }).where(eq(s.patientRecalls.id, existing.id));
      recallId = existing.id;
    } else {
      const [row] = await ctx.db.insert(s.patientRecalls).values({ practiceId: ctx.practiceId, patientId: p.id, recallTypeId: t.id, assignedOn: ctx.today }).returning({ id: s.patientRecalls.id });
      recallId = row.id;
    }
    await audit(ctx, "assign", "patient_recall", recallId, { patientId: p.id, type: t.name });
    refresh();
    return { ok: true, id: recallId };
  } catch (e) {
    return fail(e);
  }
}

export async function setRecallActive(recallId: number, active: boolean, reason?: string): Promise<RecallResult> {
  try {
    const ctx = await requirePermission("patients.edit");
    const r = await ownRecall(ctx, id.parse(recallId));
    const why = active ? null : z.string().trim().max(200).parse(reason ?? "") || "Taken off recall";
    await ctx.db.update(s.patientRecalls).set({ active, inactiveReason: why }).where(eq(s.patientRecalls.id, r.id));
    await audit(ctx, active ? "reactivate" : "deactivate", "patient_recall", r.id, { patientId: r.patientId, reason: why });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Set (or clear, with null) a hand-picked due date — e.g. "patient asked to wait until after the baby". */
export async function setRecallDue(recallId: number, due: string | null, note: string | null): Promise<RecallResult> {
  try {
    const ctx = await requirePermission("patients.edit");
    const r = await ownRecall(ctx, id.parse(recallId));
    if (due !== null && !isISODate(due)) throw new Error("Enter a valid date");
    const cleanNote = z.string().trim().max(500).nullable().parse(note) || null;
    await ctx.db
      .update(s.patientRecalls)
      .set({ dueOverride: due, overrideSetOn: due ? ctx.today : null, note: cleanNote })
      .where(eq(s.patientRecalls.id, r.id));
    await audit(ctx, "set_due", "patient_recall", r.id, { patientId: r.patientId, due, note: cleanNote });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- contact log + messages

const contactInput = z.object({
  patientId: id,
  recallTypeId: id.nullable(),
  channel: z.enum(["phone", "sms", "email", "letter", "in_person"]),
  outcome: z.enum(Object.keys(CONTACT_OUTCOMES) as [keyof typeof CONTACT_OUTCOMES, ...(keyof typeof CONTACT_OUTCOMES)[]]),
  note: z.string().trim().max(1000).nullable(),
  topic: z.enum(["treatment", "asap"]).optional(), // unscheduled treatment follow-up, or offering an earlier time
  appointmentId: id.nullable().optional(),
});

const PURPOSE = { treatment: "treatment_followup", asap: "asap_offer" } as const;

async function ownAppointment(ctx: Awaited<ReturnType<typeof requirePermission>>, appointmentId: number | null | undefined, patientId: number) {
  if (!appointmentId) return null;
  const [a] = await ctx.db.select({ id: s.appointments.id }).from(s.appointments).where(and(eq(s.appointments.practiceId, ctx.practiceId), eq(s.appointments.id, appointmentId), eq(s.appointments.patientId, patientId)));
  if (!a) throw new Error("Appointment not found");
  return a.id;
}

/** A call (or text from a personal phone, letter, chat at the desk) that happened outside Toothfairy. */
export async function logContact(input: z.input<typeof contactInput>): Promise<RecallResult> {
  try {
    const ctx = await requirePermission("schedule.edit");
    const c = contactInput.parse(input);
    const p = await ownPatient(ctx, c.patientId);
    if (c.recallTypeId) await ownType(ctx, c.recallTypeId);
    const appointmentId = await ownAppointment(ctx, c.appointmentId, p.id);
    const [row] = await ctx.db
      .insert(s.communications)
      .values({ practiceId: ctx.practiceId, patientId: p.id, channel: c.channel, direction: "out", purpose: c.topic ? PURPOSE[c.topic] : "manual", status: "logged", outcome: c.outcome, recallTypeId: c.recallTypeId, appointmentId, body: c.note || null, createdBy: ctx.user.id })
      .returning({ id: s.communications.id });
    await audit(ctx, "log_contact", "communication", row.id, { patientId: p.id, channel: c.channel, outcome: c.outcome });
    refresh();
    return { ok: true, id: row.id };
  } catch (e) {
    return fail(e);
  }
}

const messageInput = z.object({
  patientId: id,
  recallTypeId: id.nullable(),
  channel: z.enum(["sms", "email"]),
  subject: z.string().trim().max(200).optional(),
  body: z.string().trim().min(1, "The message is empty").max(1600, "Texts are limited to 1,600 characters"),
  topic: z.enum(["treatment", "asap"]).optional(),
  appointmentId: id.nullable().optional(),
});

/** Staff send one message to one patient (typed or from a template, already filled in on screen). */
export async function sendPatientMessage(input: z.input<typeof messageInput>): Promise<RecallResult> {
  try {
    const ctx = await requirePermission("schedule.edit");
    const m = messageInput.parse(input);
    const p = await ownPatient(ctx, m.patientId);
    if (m.recallTypeId) await ownType(ctx, m.recallTypeId);
    const appointmentId = await ownAppointment(ctx, m.appointmentId, p.id);
    const bad = unknownTokens(m.body);
    if (bad.length) throw new Error(`Fill in or remove {${bad.join("}, {")}} before sending`);
    let to: string | null;
    if (m.channel === "sms") {
      if (!p.textOk) throw new Error("This patient hasn't agreed to texts. Record their consent on Patient info first.");
      to = toE164(p.phone);
      if (!to) throw new Error("No mobile number on file");
    } else {
      if (!p.emailOk) throw new Error("This patient opted out of email");
      to = p.email;
      if (!to) throw new Error("No email on file");
    }
    const r = await deliver(
      ctx.db,
      { practiceId: ctx.practiceId, patientId: p.id, purpose: m.topic ? PURPOSE[m.topic] : m.recallTypeId ? "recall_reminder" : "manual", recallTypeId: m.recallTypeId, appointmentId, createdBy: ctx.user.id },
      m.channel === "sms" ? { channel: "sms", to, body: m.body } : { channel: "email", to, subject: m.subject || ctx.practice.name, body: m.body },
    );
    await audit(ctx, "send_message", "communication", r.id, { patientId: p.id, channel: m.channel, ok: r.ok });
    refresh();
    return r.ok ? { ok: true, id: r.id } : { ok: false, error: r.error ?? "Not sent" };
  } catch (e) {
    return fail(e);
  }
}

/** Send a recall rule's message to many patients from the recall list. Each goes by their preferred channel. */
export async function sendRecallBatch(recallIds: number[], ruleId: number): Promise<RecallResult> {
  try {
    const ctx = await requirePermission("schedule.edit");
    const ids = z.array(id).min(1, "Pick at least one patient").max(500).parse(recallIds);
    const [rule] = await ctx.db.select().from(s.reminderRules).where(and(eq(s.reminderRules.practiceId, ctx.practiceId), eq(s.reminderRules.id, id.parse(ruleId))));
    if (!rule || rule.kind !== "recall") throw new Error("Pick a recall message");
    const rows = (await loadRecallRows(ctx.db, ctx.practiceId, ctx.today)).filter((r) => ids.includes(r.id));
    const phone = ctx.practice.phone ?? "the office";
    let sent = 0;
    const skipped: string[] = [];
    for (const row of rows) {
      const ch = resolveChannel(rule.channel, { ...row, phone: row.phone ?? row.guarantorPhone, email: row.email ?? row.guarantorEmail });
      if (!ch.channel) {
        skipped.push(`${row.firstName} ${row.lastName} (${ch.reason})`);
        continue;
      }
      const vars: TemplateVars = { practice: ctx.practice.name, practice_phone: phone, first_name: row.preferredName ?? row.firstName, patient: `${row.firstName} ${row.lastName}`, recall: row.typeName.toLowerCase(), due_date: formatDate(row.due, { year: undefined }) };
      const r = await deliver(
        ctx.db,
        { practiceId: ctx.practiceId, patientId: row.patientId, purpose: "recall_reminder", recallTypeId: row.recallTypeId, recallDue: row.due, ruleId: rule.id, createdBy: ctx.user.id },
        ch.channel === "sms"
          ? { channel: "sms", to: ch.to, body: renderTemplate(rule.smsBody, vars) }
          : { channel: "email", to: ch.to, subject: renderTemplate(rule.emailSubject, vars), body: renderTemplate(rule.emailBody, vars) },
      );
      if (r.ok) sent++;
      else skipped.push(`${row.firstName} ${row.lastName} (${r.error})`);
    }
    await audit(ctx, "send_batch", "reminder_rule", rule.id, { requested: ids.length, sent, skipped: skipped.length });
    refresh();
    return { ok: true, message: `Sent ${sent}.${skipped.length ? ` Not sent: ${skipped.join("; ")}.` : ""}` };
  } catch (e) {
    return fail(e);
  }
}

export async function runRemindersNow(): Promise<{ ok: true; summary: RunSummary } | { ok: false; error: string }> {
  try {
    const ctx = await requirePermission("schedule.edit");
    const summary = await runReminders(ctx.db, ctx.practice, { baseUrl: await publicBaseUrl() });
    await audit(ctx, "run", "reminders", null, summary);
    refresh();
    return { ok: true, summary };
  } catch (e) {
    unstable_rethrow(e);
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

// ---------------------------------------------------------------- setup: recall types + reminder rules

const typeInput = z.object({
  id: id.optional(),
  name: z.string().trim().min(2, "Name it").max(60),
  intervalMonths: z.coerce.number().int().min(1, "At least 1 month").max(120),
  codes: z.string().transform((v) => [...new Set(v.split(/[\s,]+/).map((c) => c.trim().toUpperCase()).filter(Boolean))]),
  minutes: z.coerce.number().int().min(5).max(240),
  reason: z.string().trim().max(80).transform((v) => v || null),
  visitFeeCents: z.number().int().min(0).max(10_000_000).nullable().optional(),
  autoAssign: z.boolean(),
  remind: z.boolean(),
  replacesTypeId: id.nullable(),
  active: z.boolean(),
});

export async function saveRecallType(input: z.input<typeof typeInput>): Promise<RecallResult> {
  try {
    const ctx = await requirePermission("practice.manage");
    const t = typeInput.parse(input);
    if (!t.codes.length) throw new Error("List at least one procedure code that counts as this recall");
    const known = await ctx.db.select({ code: s.procedureCodes.code }).from(s.procedureCodes).where(and(eq(s.procedureCodes.practiceId, ctx.practiceId), inArray(s.procedureCodes.code, t.codes)));
    const unknown = t.codes.filter((c) => !known.some((k) => k.code === c));
    if (unknown.length) throw new Error(`Not in your code list: ${unknown.join(", ")}`);
    if (t.replacesTypeId) {
      await ownType(ctx, t.replacesTypeId);
      if (t.replacesTypeId === t.id) throw new Error("A recall can't replace itself");
    }
    const values = { name: t.name, intervalMonths: t.intervalMonths, codes: t.codes, minutes: t.minutes, reason: t.reason, visitFeeCents: t.visitFeeCents ?? null, autoAssign: t.autoAssign, remind: t.remind, replacesTypeId: t.replacesTypeId, active: t.active };
    let typeId: number;
    if (t.id) {
      await ownType(ctx, t.id);
      await ctx.db.update(s.recallTypes).set(values).where(eq(s.recallTypes.id, t.id));
      typeId = t.id;
    } else {
      const [row] = await ctx.db.insert(s.recallTypes).values({ ...values, practiceId: ctx.practiceId, sort: 100 }).returning({ id: s.recallTypes.id });
      typeId = row.id;
    }
    await audit(ctx, t.id ? "update" : "create", "recall_type", typeId, values);
    refresh();
    return { ok: true, id: typeId };
  } catch (e) {
    return fail(e);
  }
}

const ruleInput = z
  .object({
    id: id.optional(),
    kind: z.enum(["appointment", "recall"]),
    name: z.string().trim().min(2, "Name it").max(60),
    leadHours: z.coerce.number().int().min(1, "At least 1 hour before").max(24 * 14).nullable(),
    leadDays: z.coerce.number().int().min(-365).max(365).nullable(),
    channel: z.enum(["preferred", "sms", "email"]),
    smsBody: z.string().trim().min(1, "Write the text message").max(640),
    emailSubject: z.string().trim().min(1, "Write an email subject").max(150),
    emailBody: z.string().trim().min(1, "Write the email").max(5000),
    active: z.boolean(),
  })
  .refine((r) => (r.kind === "appointment" ? r.leadHours != null : r.leadDays != null), "Say when it goes out");

export async function saveReminderRule(input: z.input<typeof ruleInput>): Promise<RecallResult> {
  try {
    const ctx = await requirePermission("practice.manage");
    const r = ruleInput.parse(input);
    const bad = [...unknownTokens(r.smsBody), ...unknownTokens(r.emailSubject), ...unknownTokens(r.emailBody)];
    if (bad.length) throw new Error(`Unknown placeholder {${[...new Set(bad)].join("}, {")}}`);
    if (r.kind === "recall" && [r.smsBody, r.emailBody].some((b) => b.includes("{confirm_link}"))) throw new Error("{confirm_link} only works in appointment reminders");
    const values = { kind: r.kind, name: r.name, leadHours: r.kind === "appointment" ? r.leadHours : null, leadDays: r.kind === "recall" ? r.leadDays : null, channel: r.channel, smsBody: r.smsBody, emailSubject: r.emailSubject, emailBody: r.emailBody, active: r.active };
    let ruleId: number;
    if (r.id) {
      const res = await ctx.db.update(s.reminderRules).set(values).where(and(eq(s.reminderRules.practiceId, ctx.practiceId), eq(s.reminderRules.id, r.id))).returning({ id: s.reminderRules.id });
      if (!res.length) throw new Error("Rule not found");
      ruleId = r.id;
    } else {
      const [row] = await ctx.db.insert(s.reminderRules).values({ ...values, practiceId: ctx.practiceId, sort: 100 }).returning({ id: s.reminderRules.id });
      ruleId = row.id;
    }
    await audit(ctx, r.id ? "update" : "create", "reminder_rule", ruleId, { name: r.name, active: r.active });
    refresh();
    return { ok: true, id: ruleId };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- booking helper

export type RecallOption = { typeId: number; name: string; due: string; minutes: number; reason: string | null; remind: boolean; booked: boolean; bookedDate: string | null; bookedIsToday: boolean };

/** A patient's active recalls, for the booking dialog to pre-select one and add x-rays that are due. */
export async function recallOptionsFor(patientId: number): Promise<RecallOption[]> {
  const ctx = await requirePermission("schedule.view");
  const pid = id.parse(patientId);
  const rows = await loadRecallRows(ctx.db, ctx.practiceId, ctx.today, { patientId: pid });
  return rows
    .sort((a, b) => a.due.localeCompare(b.due))
    .map((r) => ({ typeId: r.recallTypeId, name: r.typeName, due: r.due, minutes: r.minutes, reason: r.reason, remind: r.remind, booked: !!r.bookedId, bookedDate: r.bookedDate, bookedIsToday: r.bookedDate === ctx.today }));
}
