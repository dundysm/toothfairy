import { and, asc, desc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import * as s from "../db/schema";
import type { AnyDb } from "../db/recall-setup";
import { conversationFor, findConversation, lastTextedPatient, patientsWithPhone } from "../db/texting";
import { DEFAULT_HOURS } from "../lib/availability";
import { localClock, minToLabel } from "../lib/dates";
import { friendlyDate, renderTemplate, toE164 } from "../lib/recall";
import { AUTO_REPLY_GAP_HOURS, classifyInbound, KEYWORD_REPLIES, maybeMeantAppointment, officeOpen, pickPatient, type InboundKind } from "../lib/texting";
import { deliver } from "./deliver";
import { getTransport } from "./transport";

/*
 * A patient's text arrives (from the SMS provider's webhook, or the dev
 * outbox's "simulate a reply"). It joins the number's conversation, and:
 * - STOP / START / HELP are handled the way carriers require;
 * - "C" / "Yes" right after an appointment reminder confirms that visit;
 * - anything else lands in the Messages inbox as unread, with an optional
 *   auto-reply when the office is closed.
 */

type Practice = typeof s.practices.$inferSelect;

export type InboundResult = { duplicate: true } | { duplicate: false; conversationId: number; messageId: number; kind: InboundKind; confirmed: number[]; autoReplied: boolean };

const REMINDER_WINDOW_DAYS = 7;

async function practicePhone(db: AnyDb, practice: Practice) {
  if (practice.phone) return practice.phone;
  const [loc] = await db.select({ phone: s.locations.phone }).from(s.locations).where(eq(s.locations.practiceId, practice.id)).orderBy(asc(s.locations.id)).limit(1);
  return loc?.phone ?? "the office";
}

/** Appointments a bare "yes" would confirm: reminded on this number since the patient last wrote, with no staff text in between. */
async function confirmable(db: AnyDb, practiceId: number, conversationId: number, today: string, now: Date) {
  const recent = await db
    .select({ id: s.communications.id, direction: s.communications.direction, purpose: s.communications.purpose, appointmentId: s.communications.appointmentId, createdAt: s.communications.createdAt })
    .from(s.communications)
    .where(and(eq(s.communications.conversationId, conversationId), gte(s.communications.createdAt, new Date(now.getTime() - REMINDER_WINDOW_DAYS * 86_400_000)), lte(s.communications.createdAt, now)))
    .orderBy(desc(s.communications.createdAt), desc(s.communications.id));
  const reminders: { commId: number; appointmentId: number }[] = [];
  for (const m of recent) {
    if (m.direction === "in") break; // they've written since: a "yes" now answers something else
    if (m.purpose === "appointment_reminder" && m.appointmentId) reminders.push({ commId: m.id, appointmentId: m.appointmentId });
    else if (m.purpose !== "auto_reply" && m.purpose !== "confirmation") {
      if (!reminders.length) return []; // the office's latest text wasn't a reminder
      break;
    }
  }
  if (!reminders.length) return [];
  const appts = await db
    .select({ id: s.appointments.id, status: s.appointments.status, date: s.appointments.date, startMin: s.appointments.startMin, patientId: s.appointments.patientId, first: sql<string>`coalesce(${s.patients.preferredName}, ${s.patients.firstName})` })
    .from(s.appointments)
    .innerJoin(s.patients, eq(s.patients.id, s.appointments.patientId))
    .where(
      and(
        eq(s.appointments.practiceId, practiceId),
        inArray(s.appointments.id, [...new Set(reminders.map((r) => r.appointmentId))]),
        inArray(s.appointments.status, ["scheduled", "confirmed"]),
        gte(s.appointments.date, today),
        eq(s.appointments.pendingApproval, false),
      ),
    )
    .orderBy(asc(s.appointments.date), asc(s.appointments.startMin));
  return appts.map((a) => ({ ...a, commIds: reminders.filter((r) => r.appointmentId === a.id).map((r) => r.commId) }));
}

export async function receiveText(
  db: AnyDb,
  practice: Practice,
  input: { from: string; body: string; externalId?: string | null; now?: Date },
): Promise<InboundResult> {
  const now = input.now ?? new Date();
  const body = input.body.slice(0, 1600);
  if (input.externalId) {
    const [dup] = await db.select({ id: s.communications.id }).from(s.communications).where(eq(s.communications.externalId, input.externalId));
    if (dup) return { duplicate: true }; // providers retry webhooks
  }
  const phone = toE164(input.from) ?? input.from.trim();
  const matches = await patientsWithPhone(db, practice.id, phone);
  let conv = await findConversation(db, practice.id, phone);
  if (!conv) conv = await conversationFor(db, practice.id, phone, pickPatient(matches, null), "open");
  else if (!conv.patientId && matches.length) {
    const pick = pickPatient(matches, await lastTextedPatient(db, conv.id));
    if (pick) conv = await conversationFor(db, practice.id, phone, pick);
  }

  const { date: today, minutes } = localClock(now, practice.timezone);
  const kind = classifyInbound(body, !!conv.optedOutAt);
  const toConfirm = kind === "confirm" ? await confirmable(db, practice.id, conv.id, today, now) : [];
  const handledConfirm = kind === "confirm" && toConfirm.length > 0;

  const [msg] = await db
    .insert(s.communications)
    .values({
      practiceId: practice.id,
      patientId: handledConfirm ? toConfirm[0].patientId : conv.patientId,
      channel: "sms",
      direction: "in",
      purpose: handledConfirm ? "confirmation" : "patient_text",
      status: "received",
      appointmentId: handledConfirm ? toConfirm[0].id : null,
      fromAddress: phone,
      toAddress: practice.smsNumber,
      body,
      externalId: input.externalId ?? null,
      conversationId: conv.id,
      createdAt: now,
      sentAt: now,
    })
    .returning({ id: s.communications.id });

  // Confirmations and keywords look after themselves; everything else (and a CANCEL that may be about an appointment) needs a person.
  const needsPerson = kind === "message" || kind === "help" || (kind === "confirm" && !handledConfirm) || (kind === "stop" && maybeMeantAppointment(body));
  await db
    .update(s.smsConversations)
    .set({
      lastMessageAt: sql`greatest(coalesce(${s.smsConversations.lastMessageAt}, ${now}), ${now})`,
      lastInboundAt: sql`greatest(coalesce(${s.smsConversations.lastInboundAt}, ${now}), ${now})`,
      ...(needsPerson ? { unread: sql`${s.smsConversations.unread} + 1`, status: "open" as const } : {}),
    })
    .where(eq(s.smsConversations.id, conv.id));

  const vars = { practice: practice.name, phone: await practicePhone(db, practice) };
  const transport = getTransport("sms");
  const reply = async (text: string, extra: { appointmentId?: number; patientId?: number | null } = {}, allowOptedOut = false) =>
    deliver(db, { practiceId: practice.id, patientId: extra.patientId ?? conv.patientId, purpose: "auto_reply", appointmentId: extra.appointmentId ?? null }, { channel: "sms", to: phone, body: text }, { allowOptedOut, now });
  const auditRow = (action: string, entity: string, entityId: number | null, data: Record<string, unknown>) =>
    db.insert(s.auditEvents).values({ practiceId: practice.id, userId: null, actor: "Patient (text message)", action, entity, entityId, data });

  let autoReplied = false;
  if (kind === "stop") {
    // Stop texting the number, and turn off text consent for whoever it belongs to so reminders fall back to email.
    // (family members with no phone of their own get texted on this number too)
    const dependents = matches.length
      ? await db.select({ id: s.patients.id, textOk: s.patients.textOk }).from(s.patients).where(and(eq(s.patients.practiceId, practice.id), isNull(s.patients.phone), inArray(s.patients.guarantorId, matches.map((m) => m.id))))
      : [];
    const off = [...matches, ...dependents].filter((m) => m.textOk).map((m) => m.id);
    if (off.length) await db.update(s.patients).set({ textOk: false }).where(inArray(s.patients.id, off));
    await db.update(s.smsConversations).set({ optedOutAt: now, optOutKeyword: body.trim().slice(0, 40), optOutPatientIds: off }).where(eq(s.smsConversations.id, conv.id));
    await auditRow("opt_out", "sms_conversation", conv.id, { keyword: body.trim().slice(0, 40), consentOff: off });
    if (!transport.handlesKeywordReplies) { await reply(KEYWORD_REPLIES.stop(vars), {}, true); autoReplied = true; }
  } else if (kind === "start") {
    const back = conv.optOutPatientIds;
    if (back.length) await db.update(s.patients).set({ textOk: true }).where(and(eq(s.patients.practiceId, practice.id), inArray(s.patients.id, back)));
    await db.update(s.smsConversations).set({ optedOutAt: null, optOutKeyword: null, optOutPatientIds: [] }).where(eq(s.smsConversations.id, conv.id));
    await auditRow("opt_in", "sms_conversation", conv.id, { consentOn: back });
    if (!transport.handlesKeywordReplies) { await reply(KEYWORD_REPLIES.start(vars)); autoReplied = true; }
  } else if (kind === "help") {
    if (!transport.handlesKeywordReplies) { await reply(KEYWORD_REPLIES.help(vars)); autoReplied = true; }
  } else if (handledConfirm) {
    for (const a of toConfirm) {
      if (a.status === "scheduled") await db.update(s.appointments).set({ status: "confirmed" }).where(eq(s.appointments.id, a.id));
      await db.update(s.communications).set({ respondedAt: now }).where(inArray(s.communications.id, a.commIds));
      await auditRow("confirm", "appointment", a.id, { communicationId: msg.id, via: "text reply" });
    }
    const when = (a: (typeof toConfirm)[number]) => `${friendlyDate(a.date)} at ${minToLabel(a.startMin)}`;
    const and = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
    const people = [...new Set(toConfirm.map((a) => a.patientId))].map((id) => toConfirm.filter((a) => a.patientId === id));
    const text =
      people.length === 1
        ? `Thanks, ${toConfirm[0].first}! You're confirmed for ${and(toConfirm.map(when))}. See you then. — ${practice.name}`
        : `Thanks! Confirmed: ${people.map((visits) => `${visits[0].first} ${and(visits.map(when))}`).join("; ")}. — ${practice.name}`;
    await reply(text, { appointmentId: toConfirm[0].id, patientId: toConfirm[0].patientId });
    autoReplied = true;
  } else if (practice.smsAfterHoursReply?.trim() && !conv.optedOutAt) {
    const recent = conv.autoReplyAt && now.getTime() - conv.autoReplyAt.getTime() < AUTO_REPLY_GAP_HOURS * 3_600_000;
    if (!recent) {
      const [loc] = await db.select({ hours: s.locations.hours, closedDates: s.locations.closedDates }).from(s.locations).where(eq(s.locations.practiceId, practice.id)).orderBy(asc(s.locations.id)).limit(1);
      if (!officeOpen(loc?.hours ?? DEFAULT_HOURS, loc?.closedDates ?? [], today, minutes)) {
        await reply(renderTemplate(practice.smsAfterHoursReply, { practice: practice.name, practice_phone: vars.phone }));
        await db.update(s.smsConversations).set({ autoReplyAt: now }).where(eq(s.smsConversations.id, conv.id));
        autoReplied = true;
      }
    }
  }
  return { duplicate: false, conversationId: conv.id, messageId: msg.id, kind, confirmed: handledConfirm ? toConfirm.map((a) => a.id) : [], autoReplied };
}

/** A delivery update from the provider. */
export async function recordDelivery(db: AnyDb, externalId: string, status: "sent" | "delivered" | "failed", error: string | null, now = new Date()) {
  const [m] = await db.select({ id: s.communications.id, status: s.communications.status }).from(s.communications).where(eq(s.communications.externalId, externalId));
  if (!m) return false;
  if (m.status === "delivered" && status === "sent") return true; // updates can arrive out of order
  await db
    .update(s.communications)
    .set(status === "delivered" ? { status, deliveredAt: now } : status === "failed" ? { status, error: error ?? "Not delivered" } : { status })
    .where(eq(s.communications.id, m.id));
  return true;
}
