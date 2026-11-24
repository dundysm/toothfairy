import { randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import * as s from "./schema";
import type { AnyDb } from "./recall-setup";
import { deliveryBlockers } from "./estatements";
import { deliver } from "../jobs/deliver";
import { planShare, settlePlan } from "./payment-plans";
import type { CheckoutStatus, Processor } from "../jobs/payments";
import { allocatePayment, openChargesByPatient } from "../lib/allocate";
import { addDays, todayISO } from "../lib/dates";
import { money } from "../lib/money";

/*
 * Patients paying online from a statement link. Pressing Pay creates a
 * pending row and a checkout session at the card processor; when the
 * processor reports it paid (webhook, or the patient landing back on the
 * statement), the payment is posted to the family's ledger exactly once:
 * a card payment split oldest balance first, like the front desk would.
 */

type Practice = typeof s.practices.$inferSelect;
type Statement = typeof s.statements.$inferSelect;
export type OnlinePayment = typeof s.onlinePayments.$inferSelect;

export class PaymentError extends Error {}
export const MIN_ONLINE_CENTS = 100;

export async function accountBalance(db: AnyDb, practiceId: number, guarantorId: number) {
  const [r] = await db
    .select({ total: sql<number>`coalesce(sum(${s.ledgerEntries.amountCents}), 0)::int` })
    .from(s.ledgerEntries)
    .where(and(eq(s.ledgerEntries.practiceId, practiceId), eq(s.ledgerEntries.guarantorId, guarantorId)));
  return r.total;
}

/** What the Pay box offers: up to today's balance; suggested = the statement's amount due (or the balance, if less). */
export async function payable(db: AnyDb, st: Statement) {
  const balance = await accountBalance(db, st.practiceId, st.guarantorId);
  const suggested = balance <= 0 ? 0 : st.amountDueCents > 0 ? Math.min(st.amountDueCents, balance) : balance;
  return { balanceCents: balance, suggestedCents: suggested };
}

export async function paymentsForStatement(db: AnyDb, statementId: number) {
  return db
    .select()
    .from(s.onlinePayments)
    .where(and(eq(s.onlinePayments.statementId, statementId), eq(s.onlinePayments.status, "paid")))
    .orderBy(desc(s.onlinePayments.paidAt));
}

/** Start checkout for an amount; returns where to send the patient. */
export async function startStatementPayment(db: AnyDb, processor: Processor, practice: Practice, st: Statement, amountCents: number, opts: { baseUrl: string; token: string; ip?: string | null }) {
  if (!practice.onlinePaymentsEnabled || processor.name === "none") throw new PaymentError("This office doesn't take payments online. Please call to pay.");
  if (!Number.isInteger(amountCents) || amountCents < MIN_ONLINE_CENTS) throw new PaymentError(`Enter at least ${money(MIN_ONLINE_CENTS)}`);
  const { balanceCents } = await payable(db, st);
  if (balanceCents <= 0) throw new PaymentError("There's nothing to pay on this account right now. Thank you!");
  if (amountCents > balanceCents) throw new PaymentError(`That's more than the account balance (${money(balanceCents)})`);
  const base = opts.baseUrl.replace(/\/$/, "");
  const [row] = await db
    .insert(s.onlinePayments)
    .values({
      practiceId: practice.id,
      guarantorId: st.guarantorId,
      statementId: st.id,
      amountCents,
      processor: processor.name,
      successUrl: "",
      cancelUrl: `${base}/s/${opts.token}?canceled=1`,
      payerIp: opts.ip ?? null,
    })
    .returning();
  const successUrl = `${base}/s/${opts.token}?paid=${row.id}`;
  const r = await processor.createCheckout({
    amountCents,
    description: `Payment to ${practice.billingName || practice.name}`,
    successUrl,
    cancelUrl: row.cancelUrl,
    reference: String(row.id),
    accountId: practice.paymentsAccountId,
    idempotencyKey: `tf-online-payment-${row.id}-${randomUUID()}`,
  });
  if (!r.ok) {
    await db.update(s.onlinePayments).set({ status: "failed", error: r.error, successUrl }).where(eq(s.onlinePayments.id, row.id));
    throw new PaymentError(r.error);
  }
  await db.update(s.onlinePayments).set({ sessionId: r.sessionId, successUrl }).where(eq(s.onlinePayments.id, row.id));
  return { onlinePaymentId: row.id, url: r.url };
}

/**
 * The processor says it's paid: post it (once). Safe to call from the webhook
 * and the return page at the same time — only one call wins the pending→paid
 * change, and only that one posts to the ledger.
 */
export async function completeOnlinePayment(db: AnyDb, where: { id: number } | { sessionId: string }, details: Omit<CheckoutStatus, "status"> = {}, now = new Date()) {
  const cond = "id" in where ? eq(s.onlinePayments.id, where.id) : eq(s.onlinePayments.sessionId, where.sessionId);
  const result = await db.transaction(async (tx) => {
    const [op] = await tx
      .update(s.onlinePayments)
      .set({ status: "paid", paidAt: now, processorPaymentId: details.processorPaymentId ?? null, cardBrand: details.cardBrand ?? null, cardLast4: details.cardLast4 ?? null, error: null })
      .where(and(cond, sql`${s.onlinePayments.status} in ('pending', 'expired')`))
      .returning();
    if (!op) return null;
    const [practice] = await tx.select().from(s.practices).where(eq(s.practices.id, op.practiceId));
    // dated today in the office's time zone, or the first day that isn't closed yet
    let receivedOn = todayISO(practice.timezone);
    if (practice.closedThrough && receivedOn <= practice.closedThrough) receivedOn = addDays(practice.closedThrough, 1);
    const entries = await tx
      .select({ patientId: s.ledgerEntries.patientId, amountCents: s.ledgerEntries.amountCents, postedOn: s.ledgerEntries.postedOn })
      .from(s.ledgerEntries)
      .where(and(eq(s.ledgerEntries.practiceId, op.practiceId), eq(s.ledgerEntries.guarantorId, op.guarantorId)));
    const allocs = allocatePayment(op.amountCents, openChargesByPatient(entries), { mode: "auto", fallbackPatientId: op.guarantorId });
    const card = [op.cardBrand ? op.cardBrand[0].toUpperCase() + op.cardBrand.slice(1) : null, op.cardLast4 ? `…${op.cardLast4}` : null].filter(Boolean).join(" ");
    const reference = `Online${card ? ` · ${card}` : ""}`;
    // on a payment plan: what the plan has due is paid first
    const share = await planShare(tx, op.practiceId, op.guarantorId, op.amountCents, receivedOn);
    const [pay] = await tx
      .insert(s.payments)
      .values({ practiceId: op.practiceId, source: "patient", guarantorId: op.guarantorId, method: "card", reference, amountCents: op.amountCents, receivedOn, paymentPlanId: share?.planCents ? share.planId : null, planCents: share?.planCents ?? 0 })
      .returning({ id: s.payments.id });
    for (const a of allocs) {
      await tx.insert(s.ledgerEntries).values({
        practiceId: op.practiceId,
        patientId: a.patientId,
        guarantorId: op.guarantorId,
        kind: "payment",
        amountCents: -a.cents,
        postedOn: receivedOn,
        description: allocs.length > 1 ? `Online payment (${money(a.cents)} of ${money(op.amountCents)})` : "Online payment",
        method: "card",
        reference,
        paymentId: pay.id,
      });
    }
    await tx.update(s.onlinePayments).set({ paymentId: pay.id }).where(eq(s.onlinePayments.id, op.id));
    await tx.insert(s.auditEvents).values({
      practiceId: op.practiceId,
      userId: null,
      actor: "Patient (online payment)",
      action: "receive",
      entity: "payment",
      entityId: pay.id,
      data: { amountCents: op.amountCents, method: "card", onlinePaymentId: op.id, statementId: op.statementId, split: allocs },
    });
    return { op: { ...op, paymentId: pay.id }, practice, receivedOn, planId: share?.planCents ? share.planId : null };
  });
  if (!result) return { posted: false as const };
  if (result.planId) await settlePlan(db, result.planId, result.receivedOn);
  await sendReceipt(db, result.practice, result.op, now).catch(() => undefined); // a receipt that fails to send doesn't undo the payment
  return { posted: true as const, paymentId: result.op.paymentId!, receivedOn: result.receivedOn };
}

/** "We received your payment", by email if we can, else by text. */
async function sendReceipt(db: AnyDb, practice: Practice, op: OnlinePayment, now: Date) {
  const [g] = await db.select().from(s.patients).where(eq(s.patients.id, op.guarantorId));
  if (!g) return;
  const blockers = await deliveryBlockers(db, practice.id, g);
  const first = g.preferredName ?? g.firstName;
  const card = op.cardLast4 ? ` (card ending ${op.cardLast4})` : "";
  if (!blockers.email) {
    const body = `Hi ${first},\n\nThank you! We received your payment of ${money(op.amountCents)}${card} on ${now.toLocaleDateString("en-US", { timeZone: practice.timezone, month: "long", day: "numeric", year: "numeric" })}.\n\nQuestions? Call us${practice.phone ? ` at ${practice.phone}` : ""}.\n\n${practice.name}`;
    await deliver(db, { practiceId: practice.id, patientId: g.id, purpose: "payment_receipt" }, { channel: "email", to: g.email!.trim(), subject: `Payment received — ${practice.name}`, body }, { now });
  } else if (!blockers.text) {
    await deliver(db, { practiceId: practice.id, patientId: g.id, purpose: "payment_receipt" }, { channel: "sms", to: blockers.mobile!, body: `Thanks, ${first}! ${practice.name} received your ${money(op.amountCents)} payment${card}.` }, { now });
  }
}

/** Ask the processor where a pending payment stands (the patient came back, or staff refreshed). */
export async function syncOnlinePayment(db: AnyDb, processor: Processor, op: OnlinePayment, accountId: string | null) {
  if (op.status !== "pending" || !op.sessionId || processor.name !== op.processor) return op.status;
  const st = await processor.checkoutStatus(op.sessionId, accountId);
  if (!st) return op.status;
  if (st.status === "paid") {
    await completeOnlinePayment(db, { id: op.id }, st);
    return "paid";
  }
  if (st.status === "expired") {
    await db.update(s.onlinePayments).set({ status: "expired" }).where(and(eq(s.onlinePayments.id, op.id), eq(s.onlinePayments.status, "pending")));
    return "expired";
  }
  return op.status;
}

export async function recentOnlinePayments(db: AnyDb, practiceId: number, limit = 15) {
  return db
    .select({ op: s.onlinePayments, first: s.patients.firstName, last: s.patients.lastName })
    .from(s.onlinePayments)
    .innerJoin(s.patients, eq(s.patients.id, s.onlinePayments.guarantorId))
    .where(and(eq(s.onlinePayments.practiceId, practiceId), eq(s.onlinePayments.status, "paid")))
    .orderBy(desc(s.onlinePayments.paidAt))
    .limit(limit);
}
