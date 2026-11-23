"use server";

import { and, asc, eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { schema as s } from "@/db";
import { linkConversation } from "@/db/texting";
import { receiveText } from "@/jobs/inbound";
import { sendStaffText } from "@/jobs/staff-text";
import { isDevOutbox } from "@/jobs/transport";
import { toE164 } from "@/lib/recall";
import { audit, requirePermission, type Ctx } from "@/lib/session";

/*
 * The Messages inbox (two-way texting). Reading and answering texts:
 * messages.send. Texting number, after-hours reply, quick replies:
 * practice.manage.
 */

export type MessageResult = { ok: true; conversationId?: number | null; message?: string } | { ok: false; error: string };

const id = z.coerce.number().int().positive();

function fail(e: unknown): MessageResult {
  unstable_rethrow(e);
  if (e instanceof z.ZodError) return { ok: false, error: e.issues[0].message };
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

async function ownConversation(ctx: Ctx, conversationId: number) {
  const [c] = await ctx.db.select().from(s.smsConversations).where(and(eq(s.smsConversations.practiceId, ctx.practiceId), eq(s.smsConversations.id, id.parse(conversationId))));
  if (!c) throw new Error("Conversation not found");
  return c;
}

async function practicePhone(ctx: Ctx) {
  if (ctx.practice.phone) return ctx.practice.phone;
  const [loc] = await ctx.db.select({ phone: s.locations.phone }).from(s.locations).where(eq(s.locations.practiceId, ctx.practiceId)).orderBy(asc(s.locations.id)).limit(1);
  return loc?.phone ?? "the office";
}

const sendInput = z.object({
  conversationId: id.nullable().optional(),
  patientId: id.nullable().optional(),
  body: z.string().trim().min(1, "The message is empty").max(1600, "Texts are limited to 1,600 characters"),
});

export async function sendText(input: z.input<typeof sendInput>): Promise<MessageResult> {
  try {
    const ctx = await requirePermission("messages.send");
    const m = sendInput.parse(input);
    const r = await sendStaffText(ctx.db, ctx.practice, { ...m, userId: ctx.user.id, practicePhone: await practicePhone(ctx) });
    await audit(ctx, "send_text", "sms_conversation", r.conversationId, { communicationId: r.id, ok: r.ok });
    refresh();
    return r.ok ? { ok: true, conversationId: r.conversationId } : { ok: false, error: r.error ?? "Not sent" };
  } catch (e) {
    return fail(e);
  }
}

export async function markConversationRead(conversationId: number): Promise<MessageResult> {
  try {
    const ctx = await requirePermission("messages.send");
    const c = await ownConversation(ctx, conversationId);
    if (c.unread) await ctx.db.update(s.smsConversations).set({ unread: 0 }).where(eq(s.smsConversations.id, c.id));
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function markConversationUnread(conversationId: number): Promise<MessageResult> {
  try {
    const ctx = await requirePermission("messages.send");
    const c = await ownConversation(ctx, conversationId);
    await ctx.db.update(s.smsConversations).set({ unread: Math.max(1, c.unread), status: "open" }).where(eq(s.smsConversations.id, c.id));
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function setConversationStatus(conversationId: number, status: "open" | "done"): Promise<MessageResult> {
  try {
    const ctx = await requirePermission("messages.send");
    const c = await ownConversation(ctx, conversationId);
    const st = z.enum(["open", "done"]).parse(status);
    await ctx.db.update(s.smsConversations).set(st === "done" ? { status: st, unread: 0 } : { status: st }).where(eq(s.smsConversations.id, c.id));
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Say who an unrecognized (or shared) number belongs to. */
export async function linkConversationPatient(conversationId: number, patientId: number): Promise<MessageResult> {
  try {
    const ctx = await requirePermission("messages.send");
    const c = await ownConversation(ctx, conversationId);
    const [p] = await ctx.db.select({ id: s.patients.id }).from(s.patients).where(and(eq(s.patients.practiceId, ctx.practiceId), eq(s.patients.id, id.parse(patientId))));
    if (!p) throw new Error("Patient not found");
    await linkConversation(ctx.db, ctx.practiceId, c.id, p.id);
    await audit(ctx, "link", "sms_conversation", c.id, { patientId: p.id, phone: c.phone });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Development only: pretend the patient texted back, through the same path a real reply takes. */
export async function simulatePatientText(phone: string, body: string): Promise<MessageResult> {
  try {
    const ctx = await requirePermission("messages.send");
    if (!isDevOutbox("sms")) throw new Error("Only available while texts go to the dev outbox");
    const from = toE164(z.string().parse(phone));
    if (!from) throw new Error("Enter a 10-digit US number");
    const text = z.string().trim().min(1, "Type what the patient says").max(1600).parse(body);
    const r = await receiveText(ctx.db, ctx.practice, { from, body: text });
    refresh();
    return r.duplicate ? { ok: true } : { ok: true, conversationId: r.conversationId };
  } catch (e) {
    return fail(e);
  }
}

const settingsInput = z.object({
  smsNumber: z.string().trim().max(30),
  afterHoursOn: z.boolean(),
  afterHoursText: z.string().trim().max(320, "Keep the auto-reply to two texts (320 characters)"),
  quickReplies: z.array(z.string().trim().max(480)).max(20),
});

export async function saveTextingSettings(input: z.input<typeof settingsInput>): Promise<MessageResult> {
  try {
    const ctx = await requirePermission("practice.manage");
    const v = settingsInput.parse(input);
    const smsNumber = v.smsNumber ? toE164(v.smsNumber) : null;
    if (v.smsNumber && !smsNumber) throw new Error("Enter the texting number as a 10-digit US number");
    if (v.afterHoursOn && !v.afterHoursText) throw new Error("Type the after-hours reply, or turn it off");
    const quick = v.quickReplies.filter(Boolean);
    const check = (t: string, allowed: string[]) => {
      const bad = [...new Set([...t.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1]).filter((k) => !allowed.includes(k)))];
      if (bad.length) throw new Error(`{${bad.join("}, {")}} can't be filled in "${t.slice(0, 40)}${t.length > 40 ? "…" : ""}". Use ${allowed.map((k) => `{${k}}`).join(", ")}.`);
    };
    if (v.afterHoursOn) check(v.afterHoursText, ["practice", "practice_phone"]);
    for (const t of quick) check(t, ["practice", "practice_phone", "first_name"]);
    if (smsNumber) {
      const [other] = await ctx.db.select({ id: s.practices.id }).from(s.practices).where(eq(s.practices.smsNumber, smsNumber));
      if (other && other.id !== ctx.practiceId) throw new Error("Another practice already uses that texting number");
    }
    await ctx.db
      .update(s.practices)
      .set({ smsNumber, smsAfterHoursReply: v.afterHoursOn ? v.afterHoursText : null, smsQuickReplies: quick })
      .where(eq(s.practices.id, ctx.practiceId));
    await audit(ctx, "update", "texting_settings", ctx.practiceId, { smsNumber, afterHours: v.afterHoursOn, quickReplies: quick.length });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
