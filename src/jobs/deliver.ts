import { eq, sql } from "drizzle-orm";
import * as s from "../db/schema";
import type { AnyDb } from "../db/recall-setup";
import { conversationFor } from "../db/texting";
import { getTransport, type OutgoingMessage } from "./transport";

export type DeliverRow = Omit<typeof s.communications.$inferInsert, "status" | "toAddress" | "subject" | "body" | "channel" | "direction" | "conversationId">;

/**
 * Record a message, hand it to the transport, and store the outcome. Every
 * text joins its number's conversation (so replies thread with it), and
 * nothing is texted to a number that has opted out.
 */
export async function deliver(db: AnyDb, row: DeliverRow, msg: OutgoingMessage, opts: { allowOptedOut?: boolean; now?: Date } = {}) {
  const now = opts.now ?? new Date();
  let conversationId: number | null = null;
  let blocked: string | null = null;
  if (msg.channel === "sms") {
    const [practice] = await db.select({ smsNumber: s.practices.smsNumber, timezone: s.practices.timezone }).from(s.practices).where(eq(s.practices.id, row.practiceId));
    const conv = await conversationFor(db, row.practiceId, msg.to, row.patientId ?? null);
    conversationId = conv.id;
    msg = { ...msg, from: msg.from ?? practice?.smsNumber ?? null };
    if (conv.optedOutAt && !opts.allowOptedOut) {
      const on = conv.optedOutAt.toLocaleDateString("en-US", { timeZone: practice?.timezone ?? "America/New_York", month: "short", day: "numeric", year: "numeric" });
      blocked = `This number texted ${(conv.optOutKeyword ?? "STOP").toUpperCase()} on ${on}. Nothing can be texted to it until it texts START.`;
    }
  }
  const [c] = await db
    .insert(s.communications)
    .values({
      ...row,
      channel: msg.channel,
      direction: "out",
      status: blocked ? "failed" : "queued",
      error: blocked,
      transport: blocked ? "opted-out" : null,
      toAddress: msg.to,
      subject: msg.channel === "email" ? msg.subject : null,
      body: msg.body,
      conversationId,
      createdAt: now,
    })
    .returning({ id: s.communications.id });
  if (conversationId) await db.update(s.smsConversations).set({ lastMessageAt: sql`greatest(coalesce(${s.smsConversations.lastMessageAt}, ${now}), ${now})` }).where(eq(s.smsConversations.id, conversationId));
  if (blocked) return { id: c.id, ok: false, error: blocked };

  const r = await getTransport(msg.channel).send(msg);
  await db
    .update(s.communications)
    .set(r.ok ? { status: "sent", transport: r.transport, sentAt: now, externalId: r.externalId ?? null } : { status: "failed", transport: r.transport, error: r.error })
    .where(eq(s.communications.id, c.id));
  if (!r.ok && r.optedOut && conversationId) {
    // the provider knows the number opted out (texted STOP before we were watching): record it so screens say so
    await db.update(s.smsConversations).set({ optedOutAt: now, optOutKeyword: "STOP" }).where(eq(s.smsConversations.id, conversationId));
  }
  return { id: c.id, ok: r.ok, error: r.ok ? null : r.error };
}
