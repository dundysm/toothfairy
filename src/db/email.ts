import { createHash } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import * as s from "./schema";
import type { AnyDb } from "./recall-setup";
import { maskEmail, normalEmail } from "../lib/email";

/*
 * Email addresses we must not email (unsubscribed, bounced, spam complaint),
 * the one-click unsubscribe link, and delivery events from the provider.
 */

export type Suppression = typeof s.emailSuppressions.$inferSelect;
type Reason = Suppression["reason"];

const sha = (t: string) => createHash("sha256").update(t).digest("hex");
export const unsubscribeHash = sha;

export async function findSuppression(db: AnyDb, practiceId: number, email: string): Promise<Suppression | null> {
  const [r] = await db.select().from(s.emailSuppressions).where(and(eq(s.emailSuppressions.practiceId, practiceId), eq(s.emailSuppressions.email, normalEmail(email))));
  return r ?? null;
}

/** Stop emailing an address, and turn off "email OK" for everyone in the practice who uses it. Keeps the first reason if it's already blocked. */
export async function suppress(db: AnyDb, practiceId: number, email: string, reason: Reason, opts: { detail?: string | null; communicationId?: number | null; userId?: number | null; actor?: string } = {}) {
  const addr = normalEmail(email);
  const existing = await findSuppression(db, practiceId, addr);
  if (existing) {
    // a spam complaint outranks an unsubscribe (it's what the address's mailbox provider will judge us on)
    if (reason === "complaint" && existing.reason !== "complaint") await db.update(s.emailSuppressions).set({ reason, detail: opts.detail ?? existing.detail }).where(eq(s.emailSuppressions.id, existing.id));
    return { created: false, suppression: existing };
  }
  const people = await db
    .select({ id: s.patients.id })
    .from(s.patients)
    .where(and(eq(s.patients.practiceId, practiceId), eq(s.patients.emailOk, true), sql`lower(trim(${s.patients.email})) = ${addr}`));
  const off = people.map((p) => p.id);
  if (off.length) await db.update(s.patients).set({ emailOk: false }).where(inArray(s.patients.id, off));
  const [row] = await db
    .insert(s.emailSuppressions)
    .values({ practiceId, email: addr, reason, detail: opts.detail?.slice(0, 500) ?? null, communicationId: opts.communicationId ?? null, consentOffPatientIds: off, createdBy: opts.userId ?? null })
    .onConflictDoNothing()
    .returning();
  if (!row) return { created: false, suppression: (await findSuppression(db, practiceId, addr))! };
  await db.insert(s.auditEvents).values({
    practiceId,
    userId: opts.userId ?? null,
    actor: opts.actor ?? (reason === "unsubscribe" ? "Patient (email link)" : reason === "manual" ? "Staff" : "Email provider"),
    action: "email_blocked",
    entity: "email_suppression",
    entityId: row.id,
    data: { reason, consentOff: off, communicationId: opts.communicationId ?? null },
  });
  return { created: true, suppression: row };
}

/** Allow email to an address again; "email OK" comes back for the patients the block turned it off for (if their address is unchanged). */
export async function unsuppress(db: AnyDb, practiceId: number, id: number, user: { id: number; name: string } | null) {
  const [row] = await db.select().from(s.emailSuppressions).where(and(eq(s.emailSuppressions.practiceId, practiceId), eq(s.emailSuppressions.id, id)));
  if (!row) return null;
  await db.delete(s.emailSuppressions).where(eq(s.emailSuppressions.id, row.id));
  if (row.consentOffPatientIds.length) {
    await db
      .update(s.patients)
      .set({ emailOk: true })
      .where(and(eq(s.patients.practiceId, practiceId), inArray(s.patients.id, row.consentOffPatientIds), sql`lower(trim(${s.patients.email})) = ${row.email}`));
  }
  await db.insert(s.auditEvents).values({ practiceId, userId: user?.id ?? null, actor: user?.name ?? "System", action: "email_unblocked", entity: "email_suppression", entityId: row.id, data: { email: row.email, reason: row.reason, consentOn: row.consentOffPatientIds } });
  return row;
}

export async function listSuppressions(db: AnyDb, practiceId: number) {
  return db
    .select({ id: s.emailSuppressions.id, email: s.emailSuppressions.email, reason: s.emailSuppressions.reason, detail: s.emailSuppressions.detail, createdAt: s.emailSuppressions.createdAt, by: s.users.name })
    .from(s.emailSuppressions)
    .leftJoin(s.users, eq(s.users.id, s.emailSuppressions.createdBy))
    .where(eq(s.emailSuppressions.practiceId, practiceId))
    .orderBy(desc(s.emailSuppressions.createdAt), desc(s.emailSuppressions.id));
}

// ---------------------------------------------------------------- unsubscribe link

async function byUnsubscribeToken(db: AnyDb, token: string) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  const [row] = await db
    .select({ id: s.communications.id, practiceId: s.communications.practiceId, to: s.communications.toAddress, practice: s.practices.name, phone: s.practices.phone })
    .from(s.communications)
    .innerJoin(s.practices, eq(s.practices.id, s.communications.practiceId))
    .where(eq(s.communications.unsubscribeHash, sha(token)));
  return row?.to ? row : null;
}

/** What the unsubscribe page shows (never the whole address). */
export async function unsubscribeInfo(db: AnyDb, token: string) {
  const row = await byUnsubscribeToken(db, token);
  if (!row) return null;
  const blocked = await findSuppression(db, row.practiceId, row.to!);
  return { practice: row.practice, phone: row.phone, masked: maskEmail(row.to!), done: !!blocked };
}

export async function unsubscribeByToken(db: AnyDb, token: string) {
  const row = await byUnsubscribeToken(db, token);
  if (!row) return null;
  await suppress(db, row.practiceId, row.to!, "unsubscribe", { communicationId: row.id });
  return { practice: row.practice, phone: row.phone, masked: maskEmail(row.to!) };
}

// ---------------------------------------------------------------- provider events

export type EmailEvent = { type: "delivered" | "bounce" | "complaint"; email: string; messageId?: string | null; permanent?: boolean; detail?: string | null };

/** A delivery, bounce or spam complaint reported by the email provider. */
export async function recordEmailEvent(db: AnyDb, ev: EmailEvent, now = new Date()) {
  const addr = normalEmail(ev.email);
  const ids = ev.messageId ? [...new Set([ev.messageId, ev.messageId.replace(/^<|>$/g, ""), `<${ev.messageId.replace(/^<|>$/g, "")}>`])] : [];
  const [byId] = ids.length
    ? await db.select({ id: s.communications.id, practiceId: s.communications.practiceId, status: s.communications.status }).from(s.communications).where(and(eq(s.communications.channel, "email"), inArray(s.communications.externalId, ids)))
    : [];
  // no message id we know: the latest email to the address
  const [latest] = byId
    ? [byId]
    : await db
        .select({ id: s.communications.id, practiceId: s.communications.practiceId, status: s.communications.status })
        .from(s.communications)
        .where(and(eq(s.communications.channel, "email"), eq(s.communications.direction, "out"), sql`lower(${s.communications.toAddress}) = ${addr}`))
        .orderBy(desc(s.communications.createdAt), desc(s.communications.id))
        .limit(1);
  if (!latest) return { matched: false as const };
  if (ev.type === "delivered") {
    if (latest.status !== "failed") await db.update(s.communications).set({ status: "delivered", deliveredAt: now }).where(eq(s.communications.id, latest.id));
    return { matched: true as const, suppressed: false };
  }
  if (ev.type === "bounce") {
    const why = ev.detail?.trim() || (ev.permanent === false ? "Temporarily undeliverable" : "The address doesn't exist");
    await db.update(s.communications).set({ status: "failed", error: `Bounced: ${why}`.slice(0, 500) }).where(eq(s.communications.id, latest.id));
    if (ev.permanent === false) return { matched: true as const, suppressed: false }; // mailbox full etc.: try again next time
    const r = await suppress(db, latest.practiceId, addr, "bounce", { detail: why, communicationId: latest.id });
    return { matched: true as const, suppressed: r.created };
  }
  const r = await suppress(db, latest.practiceId, addr, "complaint", { detail: ev.detail ?? "Marked as spam", communicationId: latest.id });
  return { matched: true as const, suppressed: r.created };
}

/**
 * Turn a webhook body into events. Understands a plain format
 * ({type, email, messageId?, permanent?, detail?}, or a list of them) and
 * Amazon SES notifications (delivered through SNS).
 */
export function parseEmailEvents(body: unknown): EmailEvent[] {
  const list = Array.isArray(body) ? body : [body];
  const out: EmailEvent[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    // SNS envelope: the SES notification is a JSON string in Message
    if (o.Type === "Notification" && typeof o.Message === "string") {
      try {
        out.push(...parseEmailEvents(JSON.parse(o.Message)));
      } catch {
        /* not JSON: ignore */
      }
      continue;
    }
    const sesType = (o.notificationType ?? o.eventType) as string | undefined;
    if (sesType && typeof o.mail === "object" && o.mail) {
      const mail = o.mail as { messageId?: string; commonHeaders?: { messageId?: string } };
      const messageId = mail.commonHeaders?.messageId ?? mail.messageId ?? null;
      if (sesType === "Bounce" && o.bounce && typeof o.bounce === "object") {
        const b = o.bounce as { bounceType?: string; bouncedRecipients?: { emailAddress: string; diagnosticCode?: string }[] };
        for (const r of b.bouncedRecipients ?? []) out.push({ type: "bounce", email: r.emailAddress, messageId, permanent: b.bounceType === "Permanent", detail: r.diagnosticCode ?? null });
      } else if (sesType === "Complaint" && o.complaint && typeof o.complaint === "object") {
        const c = o.complaint as { complainedRecipients?: { emailAddress: string }[]; complaintFeedbackType?: string };
        for (const r of c.complainedRecipients ?? []) out.push({ type: "complaint", email: r.emailAddress, messageId, detail: c.complaintFeedbackType ?? null });
      } else if (sesType === "Delivery" && o.delivery && typeof o.delivery === "object") {
        const d = o.delivery as { recipients?: string[] };
        for (const r of d.recipients ?? []) out.push({ type: "delivered", email: r, messageId });
      }
      continue;
    }
    if ((o.type === "delivered" || o.type === "bounce" || o.type === "complaint") && typeof o.email === "string") {
      out.push({
        type: o.type,
        email: o.email,
        messageId: typeof o.messageId === "string" ? o.messageId : null,
        permanent: typeof o.permanent === "boolean" ? o.permanent : undefined,
        detail: typeof o.detail === "string" ? o.detail : null,
      });
    }
  }
  return out;
}
