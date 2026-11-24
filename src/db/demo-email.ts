import { and, asc, eq, inArray, notInArray, sql } from "drizzle-orm";
import * as s from "./schema";
import type { AnyDb } from "./recall-setup";
import { suppress } from "./email";

/**
 * Demo email setup: the practice's sending identity, a handful of accounts on
 * emailed statements (one whose address bounced, so it falls back to print),
 * and a patient who unsubscribed. Runs once (marker: audit action seed-email). Dev only.
 */
export async function seedEmail(db: AnyDb, P: number) {
  const [done] = await db.select({ id: s.auditEvents.id }).from(s.auditEvents).where(and(eq(s.auditEvents.practiceId, P), eq(s.auditEvents.action, "seed-email"))).limit(1);
  if (done) return;
  const [p] = await db.select().from(s.practices).where(eq(s.practices.id, P));
  if (!p.emailFromAddress) {
    await db.update(s.practices).set({ emailFromAddress: "hello@demo-family-dental.test", emailReplyTo: "frontdesk@demo-family-dental.test" }).where(eq(s.practices.id, P));
  }
  // guarantors who owe money and have an email
  const owing = await db
    .select({ id: s.patients.id, email: s.patients.email })
    .from(s.patients)
    .where(
      and(
        eq(s.patients.practiceId, P),
        eq(s.patients.status, "active"),
        eq(s.patients.emailOk, true),
        sql`${s.patients.email} is not null`,
        sql`${s.patients.guarantorId} = ${s.patients.id}`,
        sql`(select coalesce(sum(l.amount_cents), 0) from ledger_entries l where l.guarantor_id = ${s.patients.id}) > 0`,
      ),
    )
    .orderBy(asc(s.patients.id))
    .limit(6);
  if (owing.length) await db.update(s.patients).set({ statementByEmail: true }).where(inArray(s.patients.id, owing.map((o) => o.id)));
  // the last of them: the address bounced
  const bounced = owing.at(-1);
  if (bounced?.email) await suppress(db, P, bounced.email, "bounce", { detail: "550 5.1.1 The email account that you tried to reach does not exist." });
  // someone else unsubscribed
  const [other] = await db
    .select({ email: s.patients.email })
    .from(s.patients)
    .where(and(eq(s.patients.practiceId, P), eq(s.patients.emailOk, true), sql`${s.patients.email} is not null`, owing.length ? notInArray(s.patients.id, owing.map((o) => o.id)) : undefined))
    .orderBy(asc(s.patients.id))
    .offset(12)
    .limit(1);
  if (other?.email) await suppress(db, P, other.email, "unsubscribe");
  await db.insert(s.auditEvents).values({ practiceId: P, userId: null, actor: "Demo seed", action: "seed-email", entity: "practice", entityId: P, data: {} });
}

/**
 * Demo text-to-pay: online payments on, a few accounts (with text consent)
 * get their statements by text. Runs once (marker: audit action seed-text-to-pay). Dev only.
 */
export async function seedTextToPay(db: AnyDb, P: number) {
  const [done] = await db.select({ id: s.auditEvents.id }).from(s.auditEvents).where(and(eq(s.auditEvents.practiceId, P), eq(s.auditEvents.action, "seed-text-to-pay"))).limit(1);
  if (done) return;
  await db.update(s.practices).set({ onlinePaymentsEnabled: true }).where(eq(s.practices.id, P));
  const stopped = (await db.select({ phone: s.smsConversations.phone }).from(s.smsConversations).where(and(eq(s.smsConversations.practiceId, P), sql`${s.smsConversations.optedOutAt} is not null`))).map((c) => c.phone.slice(-10));
  const texters = await db
    .select({ id: s.patients.id, phone: s.patients.phone })
    .from(s.patients)
    .where(
      and(
        eq(s.patients.practiceId, P),
        eq(s.patients.status, "active"),
        eq(s.patients.textOk, true),
        eq(s.patients.statementByEmail, false),
        sql`${s.patients.phone} is not null`,
        sql`${s.patients.guarantorId} = ${s.patients.id}`,
        sql`(select coalesce(sum(l.amount_cents), 0) from ledger_entries l where l.guarantor_id = ${s.patients.id}) > 0`,
      ),
    )
    .orderBy(asc(s.patients.id));
  const pick = texters.filter((t) => !stopped.includes(t.phone!.replace(/\D/g, "").slice(-10))).slice(0, 3);
  if (pick.length) await db.update(s.patients).set({ statementByText: true }).where(inArray(s.patients.id, pick.map((p) => p.id)));
  await db.insert(s.auditEvents).values({ practiceId: P, userId: null, actor: "Demo seed", action: "seed-text-to-pay", entity: "practice", entityId: P, data: { texters: pick.map((p) => p.id) } });
}
