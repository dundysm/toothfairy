import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import * as s from "../db/schema";
import type { AnyDb } from "../db/recall-setup";
import { findSuppression, suppress, unsubscribeHash } from "../db/email";
import { conversationFor } from "../db/texting";
import { formatFrom, renderEmail, SUPPRESSION_LABEL } from "../lib/email";
import { getTransport, smtpConfig, type OutgoingMessage } from "./transport";

export type DeliverRow = Omit<typeof s.communications.$inferInsert, "status" | "toAddress" | "subject" | "body" | "channel" | "direction" | "conversationId">;

/** Where links in patient messages point. Null in production without TOOTHFAIRY_PUBLIC_URL (better no link than a broken one). */
export function linkBase(given?: string | null) {
  const b = given ?? process.env.TOOTHFAIRY_PUBLIC_URL ?? (process.env.NODE_ENV === "production" ? null : "http://localhost:3100");
  return b ? b.replace(/\/$/, "") : null;
}

type Practice = typeof s.practices.$inferSelect;

/** From / Reply-To for a practice's patient emails. */
export function emailIdentity(practice: Practice, env: Record<string, string | undefined> = process.env) {
  const address = practice.emailFromAddress || smtpConfig(env)?.from || null;
  const from = address ? (address.includes("<") ? address : formatFrom(practice.emailFromName || practice.name, address)) : null;
  const domain = address?.match(/@([^>\s]+)/)?.[1] ?? "toothfairy.local";
  return { from, replyTo: practice.emailReplyTo || null, domain };
}

/**
 * Record a message, hand it to the transport, and store the outcome. Every
 * text joins its number's conversation (so replies thread with it); emails get
 * the practice's branding and a one-click unsubscribe link. Nothing goes to a
 * number that texted STOP or an address that unsubscribed or bounced.
 */
export async function deliver(db: AnyDb, row: DeliverRow, msg: OutgoingMessage, opts: { allowOptedOut?: boolean; now?: Date; baseUrl?: string | null } = {}) {
  const now = opts.now ?? new Date();
  let conversationId: number | null = null;
  let blocked: string | null = null;
  const [practice] = await db.select().from(s.practices).where(eq(s.practices.id, row.practiceId));
  const on = (d: Date) => d.toLocaleDateString("en-US", { timeZone: practice?.timezone ?? "America/New_York", month: "short", day: "numeric", year: "numeric" });
  if (msg.channel === "sms") {
    const conv = await conversationFor(db, row.practiceId, msg.to, row.patientId ?? null);
    conversationId = conv.id;
    msg = { ...msg, from: msg.from ?? practice?.smsNumber ?? null };
    if (conv.optedOutAt && !opts.allowOptedOut) {
      blocked = `This number texted ${(conv.optOutKeyword ?? "STOP").toUpperCase()} on ${on(conv.optedOutAt)}. Nothing can be texted to it until it texts START.`;
    }
  } else {
    const sup = await findSuppression(db, row.practiceId, msg.to);
    if (sup) blocked = `${msg.to} ${SUPPRESSION_LABEL[sup.reason]} on ${on(sup.createdAt)}. Nothing can be emailed to it until it's removed from the blocked list (Practice settings → Email).`;
  }
  const unsubToken = msg.channel === "email" && !blocked ? randomBytes(18).toString("base64url") : null;
  const [c] = await db
    .insert(s.communications)
    .values({
      ...row,
      channel: msg.channel,
      direction: "out",
      status: blocked ? "failed" : "queued",
      error: blocked,
      transport: blocked ? (msg.channel === "sms" ? "opted-out" : "blocked") : null,
      toAddress: msg.to,
      subject: msg.channel === "email" ? msg.subject : null,
      body: msg.body,
      conversationId,
      unsubscribeHash: unsubToken ? unsubscribeHash(unsubToken) : null,
      createdAt: now,
    })
    .returning({ id: s.communications.id });
  if (conversationId) await db.update(s.smsConversations).set({ lastMessageAt: sql`greatest(coalesce(${s.smsConversations.lastMessageAt}, ${now}), ${now})` }).where(eq(s.smsConversations.id, conversationId));
  if (blocked) return { id: c.id, ok: false, error: blocked };

  if (msg.channel === "email" && practice) {
    const base = linkBase(opts.baseUrl);
    const unsubscribeUrl = base && unsubToken ? `${base}/u/${unsubToken}` : null;
    const id = emailIdentity(practice);
    const rendered = renderEmail({ practice, subject: msg.subject, body: msg.body, unsubscribeUrl });
    msg = {
      ...msg,
      body: rendered.text,
      html: rendered.html,
      from: msg.from ?? id.from,
      replyTo: msg.replyTo ?? id.replyTo,
      messageId: `<tf.${c.id}.${randomBytes(6).toString("hex")}@${id.domain}>`,
      headers: {
        ...msg.headers,
        ...(base && unsubToken ? { "List-Unsubscribe": `<${base}/api/email/unsubscribe/${unsubToken}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } : {}),
      },
    };
  }

  const r = await getTransport(msg.channel).send(msg);
  const externalId = r.ok ? (r.externalId ?? (msg.channel === "email" ? msg.messageId : null) ?? null) : null;
  await db
    .update(s.communications)
    .set(r.ok ? { status: "sent", transport: r.transport, sentAt: now, externalId } : { status: "failed", transport: r.transport, error: r.error })
    .where(eq(s.communications.id, c.id));
  if (!r.ok && r.optedOut && conversationId) {
    // the provider knows the number opted out (texted STOP before we were watching): record it so screens say so
    await db.update(s.smsConversations).set({ optedOutAt: now, optOutKeyword: "STOP" }).where(eq(s.smsConversations.id, conversationId));
  }
  if (!r.ok && r.bounced && msg.channel === "email") await suppress(db, row.practiceId, msg.to, "bounce", { detail: r.error, communicationId: c.id });
  return { id: c.id, ok: r.ok, error: r.ok ? null : r.error };
}
