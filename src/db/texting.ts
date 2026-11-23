import { and, asc, desc, eq, gt, ilike, isNull, or, sql } from "drizzle-orm";
import * as s from "./schema";
import type { AnyDb } from "./recall-setup";
import { phoneKey } from "../lib/texting";

/*
 * Text conversations: one per phone number per practice. Messages are rows in
 * `communications` (channel sms) pointing at their conversation.
 */

export type Conversation = typeof s.smsConversations.$inferSelect;

/** The conversation for a number, created on first use. Fills in the patient if it didn't have one. */
export async function conversationFor(db: AnyDb, practiceId: number, phone: string, patientId: number | null, status: "open" | "done" = "done"): Promise<Conversation> {
  await db.insert(s.smsConversations).values({ practiceId, phone, patientId, status }).onConflictDoNothing();
  const [c] = await db.select().from(s.smsConversations).where(and(eq(s.smsConversations.practiceId, practiceId), eq(s.smsConversations.phone, phone)));
  if (!c.patientId && patientId) {
    await db.update(s.smsConversations).set({ patientId }).where(eq(s.smsConversations.id, c.id));
    c.patientId = patientId;
  }
  return c;
}

export async function findConversation(db: AnyDb, practiceId: number, phone: string): Promise<Conversation | null> {
  const [c] = await db.select().from(s.smsConversations).where(and(eq(s.smsConversations.practiceId, practiceId), eq(s.smsConversations.phone, phone)));
  return c ?? null;
}

const digits = (col: typeof s.patients.phone) => sql`right(regexp_replace(coalesce(${col}, ''), '\\D', '', 'g'), 10)`;

/** Patients whose phone is this number, however it was typed. */
export async function patientsWithPhone(db: AnyDb, practiceId: number, phone: string) {
  const key = phoneKey(phone);
  if (!key) return [];
  return db
    .select({ id: s.patients.id, firstName: s.patients.firstName, lastName: s.patients.lastName, preferredName: s.patients.preferredName, guarantorId: s.patients.guarantorId, status: s.patients.status, textOk: s.patients.textOk, birthDate: s.patients.birthDate })
    .from(s.patients)
    .where(and(eq(s.patients.practiceId, practiceId), sql`${digits(s.patients.phone)} = ${key}`))
    .orderBy(asc(s.patients.id));
}

export type ConversationFilter = "open" | "unread" | "done" | "all";

export type ConversationRow = {
  id: number;
  phone: string;
  patientId: number | null;
  patientName: string | null;
  status: "open" | "done";
  unread: number;
  optedOut: boolean;
  lastMessageAt: string | null;
  lastBody: string | null;
  lastDirection: "in" | "out" | null;
  lastPurpose: string | null;
};

export async function listConversations(db: AnyDb, practiceId: number, opts: { show: ConversationFilter; q?: string; limit?: number }): Promise<ConversationRow[]> {
  const c = s.smsConversations;
  const q = opts.q?.trim();
  const qDigits = q?.replace(/\D/g, "") ?? "";
  const rows = await db
    .select({
      id: c.id,
      phone: c.phone,
      patientId: c.patientId,
      first: s.patients.firstName,
      last: s.patients.lastName,
      preferred: s.patients.preferredName,
      status: c.status,
      unread: c.unread,
      optedOutAt: c.optedOutAt,
      lastMessageAt: c.lastMessageAt,
      lastBody: sql<string | null>`(select m.body from communications m where m.conversation_id = ${c.id} and m.purpose <> 'auto_reply' order by m.created_at desc, m.id desc limit 1)`,
      lastDirection: sql<"in" | "out" | null>`(select m.direction from communications m where m.conversation_id = ${c.id} and m.purpose <> 'auto_reply' order by m.created_at desc, m.id desc limit 1)`,
      lastPurpose: sql<string | null>`(select m.purpose::text from communications m where m.conversation_id = ${c.id} and m.purpose <> 'auto_reply' order by m.created_at desc, m.id desc limit 1)`,
    })
    .from(c)
    .leftJoin(s.patients, eq(s.patients.id, c.patientId))
    .where(
      and(
        eq(c.practiceId, practiceId),
        sql`${c.lastMessageAt} is not null`,
        opts.show === "open" ? eq(c.status, "open") : opts.show === "done" ? eq(c.status, "done") : opts.show === "unread" ? gt(c.unread, 0) : undefined,
        q
          ? or(
              ilike(sql`${s.patients.firstName} || ' ' || ${s.patients.lastName}`, `%${q.replace(/[\\%_]/g, (m) => "\\" + m)}%`),
              ilike(s.patients.preferredName, `%${q.replace(/[\\%_]/g, (m) => "\\" + m)}%`),
              qDigits.length >= 3 ? sql`${c.phone} like ${"%" + qDigits + "%"}` : undefined,
            )
          : undefined,
      ),
    )
    .orderBy(desc(c.lastMessageAt), desc(c.id))
    .limit(opts.limit ?? 200);
  return rows.map((r) => ({
    id: r.id,
    phone: r.phone,
    patientId: r.patientId,
    patientName: r.first ? `${r.preferred && r.preferred !== r.first ? `${r.first} "${r.preferred}"` : r.first} ${r.last}` : null,
    status: r.status,
    unread: r.unread,
    optedOut: !!r.optedOutAt,
    lastMessageAt: r.lastMessageAt?.toISOString() ?? null,
    lastBody: r.lastBody,
    lastDirection: r.lastDirection,
    lastPurpose: r.lastPurpose,
  }));
}

export type ThreadMessage = {
  id: number;
  direction: "in" | "out";
  purpose: string;
  status: string;
  body: string | null;
  error: string | null;
  transport: string | null;
  patientId: number | null;
  patientFirst: string | null;
  appointmentId: number | null;
  byName: string | null;
  ruleName: string | null;
  at: string;
  deliveredAt: string | null;
};

export async function conversationMessages(db: AnyDb, practiceId: number, conversationId: number, limit = 300): Promise<ThreadMessage[]> {
  const m = s.communications;
  const rows = await db
    .select({
      id: m.id,
      direction: m.direction,
      purpose: m.purpose,
      status: m.status,
      body: m.body,
      error: m.error,
      transport: m.transport,
      patientId: m.patientId,
      patientFirst: sql<string | null>`coalesce(${s.patients.preferredName}, ${s.patients.firstName})`,
      appointmentId: m.appointmentId,
      byName: s.users.name,
      ruleName: s.reminderRules.name,
      createdAt: m.createdAt,
      deliveredAt: m.deliveredAt,
    })
    .from(m)
    .leftJoin(s.patients, eq(s.patients.id, m.patientId))
    .leftJoin(s.users, eq(s.users.id, m.createdBy))
    .leftJoin(s.reminderRules, eq(s.reminderRules.id, m.ruleId))
    .where(and(eq(m.practiceId, practiceId), eq(m.conversationId, conversationId)))
    .orderBy(desc(m.createdAt), desc(m.id))
    .limit(limit);
  return rows.reverse().map((r) => ({ ...r, at: r.createdAt.toISOString(), deliveredAt: r.deliveredAt?.toISOString() ?? null }));
}

export async function unreadTotal(db: AnyDb, practiceId: number) {
  const [r] = await db
    .select({ n: sql<number>`coalesce(sum(${s.smsConversations.unread}), 0)::int` })
    .from(s.smsConversations)
    .where(and(eq(s.smsConversations.practiceId, practiceId), gt(s.smsConversations.unread, 0)));
  return r?.n ?? 0;
}

/** Point a conversation at a patient; their earlier unmatched texts move with it. */
export async function linkConversation(db: AnyDb, practiceId: number, conversationId: number, patientId: number) {
  await db.update(s.smsConversations).set({ patientId }).where(and(eq(s.smsConversations.practiceId, practiceId), eq(s.smsConversations.id, conversationId)));
  await db
    .update(s.communications)
    .set({ patientId })
    .where(and(eq(s.communications.practiceId, practiceId), eq(s.communications.conversationId, conversationId), isNull(s.communications.patientId)));
}

/** Most recent patient the office texted on this conversation. */
export async function lastTextedPatient(db: AnyDb, conversationId: number) {
  const [r] = await db
    .select({ patientId: s.communications.patientId })
    .from(s.communications)
    .where(and(eq(s.communications.conversationId, conversationId), eq(s.communications.direction, "out"), sql`${s.communications.patientId} is not null`))
    .orderBy(desc(s.communications.createdAt), desc(s.communications.id))
    .limit(1);
  return r?.patientId ?? null;
}
