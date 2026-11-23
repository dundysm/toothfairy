import { and, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import * as s from "../db/schema";
import type { AnyDb } from "../db/recall-setup";
import { findConversation } from "../db/texting";
import { renderTemplate, toE164 } from "../lib/recall";
import { deliver } from "./deliver";

type Practice = typeof s.practices.$inferSelect;

export class TextError extends Error {}

/**
 * Staff text a patient from the Messages inbox: into an existing
 * conversation, or a new one to a patient's mobile number. Replying is
 * allowed once the number has texted the office; starting a conversation
 * needs the patient's recorded text consent.
 */
export async function sendStaffText(
  db: AnyDb,
  practice: Practice,
  input: { conversationId?: number | null; patientId?: number | null; body: string; userId: number; practicePhone: string; now?: Date },
) {
  let conv = null as Awaited<ReturnType<typeof findConversation>>;
  let phone: string | null = null;
  let patientId: number | null = null;
  if (input.conversationId) {
    [conv] = await db.select().from(s.smsConversations).where(and(eq(s.smsConversations.practiceId, practice.id), eq(s.smsConversations.id, input.conversationId)));
    if (!conv) throw new TextError("Conversation not found");
    phone = conv.phone;
    patientId = conv.patientId;
  } else if (input.patientId) {
    const g = alias(s.patients, "g");
    const [row] = await db
      .select({ id: s.patients.id, phone: s.patients.phone, gPhone: g.phone })
      .from(s.patients)
      .leftJoin(g, eq(g.id, s.patients.guarantorId))
      .where(and(eq(s.patients.practiceId, practice.id), eq(s.patients.id, input.patientId)));
    if (!row) throw new TextError("Patient not found");
    phone = toE164(row.phone) ?? toE164(row.gPhone);
    if (!phone) throw new TextError("No mobile number on file for this patient or their guarantor");
    conv = await findConversation(db, practice.id, phone);
    patientId = row.id;
  } else throw new TextError("Pick a conversation or a patient");

  const patient = patientId ? (await db.select().from(s.patients).where(eq(s.patients.id, patientId)))[0] : null;
  if (conv?.optedOutAt) throw new TextError(`This number texted ${(conv.optOutKeyword ?? "STOP").toUpperCase()}, so it can't be texted until it texts START.`);
  if (!conv?.lastInboundAt && !patient?.textOk) {
    throw new TextError(
      patient
        ? `${patient.preferredName ?? patient.firstName} hasn't agreed to texts. Record their consent on Patient info first (once they text you, you can reply).`
        : "This number hasn't texted the office. Link it to a patient with text consent first.",
    );
  }
  const text = renderTemplate(input.body.trim(), { practice: practice.name, practice_phone: input.practicePhone, first_name: patient ? (patient.preferredName ?? patient.firstName) : undefined });
  if (!text) throw new TextError("The message is empty");
  if (text.length > 1600) throw new TextError("Texts are limited to 1,600 characters");
  const bad = [...new Set([...text.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1]))]; // anything not filled in above
  if (bad.length) throw new TextError(`Fill in or remove {${bad.join("}, {")}} before sending`);

  const r = await deliver(db, { practiceId: practice.id, patientId, purpose: "manual", createdBy: input.userId }, { channel: "sms", to: phone, body: text }, { now: input.now });
  const after = await findConversation(db, practice.id, phone);
  if (after) await db.update(s.smsConversations).set({ unread: 0 }).where(eq(s.smsConversations.id, after.id)); // answering = read
  return { ...r, conversationId: after?.id ?? null };
}
