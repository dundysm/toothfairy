import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { schema as s } from "@/db";
import { ageAccount } from "@/lib/aging";
import { emailBlocker, normalEmail, textBlocker } from "@/lib/email";
import { toE164 } from "@/lib/recall";
import { buildStatement } from "@/lib/statement";
import { addDays } from "@/lib/dates";
import { planDueBy, statementWindow } from "@/lib/payment-plan";
import { pendingInsurance } from "@/db/finance-charges";
import { activePlanSummaries, statementPlan } from "@/db/payment-plans";
import { heldAccounts } from "@/db/collections";
import type { Ctx } from "@/lib/session";

/*
 * Billing office queries: payments + receipts, deposits, statements, day sheet.
 * Every query is scoped to ctx.practiceId.
 */

// ---------------------------------------------------------------- payments

export async function getPayment(ctx: Ctx, paymentId: number) {
  const [p] = await ctx.db
    .select({ payment: s.payments, guarantor: s.patients, carrier: s.carriers, createdBy: s.users.name })
    .from(s.payments)
    .innerJoin(s.patients, eq(s.patients.id, s.payments.guarantorId))
    .leftJoin(s.carriers, eq(s.carriers.id, s.payments.carrierId))
    .leftJoin(s.users, eq(s.users.id, s.payments.createdBy))
    .where(and(eq(s.payments.practiceId, ctx.practiceId), eq(s.payments.id, paymentId)));
  if (!p) return null;
  const allocations = await ctx.db
    .select({ id: s.ledgerEntries.id, patientId: s.ledgerEntries.patientId, first: s.patients.firstName, last: s.patients.lastName, amountCents: s.ledgerEntries.amountCents, reversesId: s.ledgerEntries.reversesId })
    .from(s.ledgerEntries)
    .innerJoin(s.patients, eq(s.patients.id, s.ledgerEntries.patientId))
    .where(and(eq(s.ledgerEntries.practiceId, ctx.practiceId), eq(s.ledgerEntries.paymentId, paymentId)))
    .orderBy(asc(s.ledgerEntries.id));
  const [bal] = await ctx.db
    .select({ total: sql<number>`coalesce(sum(${s.ledgerEntries.amountCents}), 0)::int` })
    .from(s.ledgerEntries)
    .where(and(eq(s.ledgerEntries.practiceId, ctx.practiceId), eq(s.ledgerEntries.guarantorId, p.guarantor.id)));
  return { ...p, allocations: allocations.filter((a) => !a.reversesId), familyBalanceCents: bal.total };
}

/** Payments received but not yet on a deposit (voided ones excluded). */
export function undepositedPayments(ctx: Ctx) {
  return ctx.db
    .select({
      id: s.payments.id,
      source: s.payments.source,
      method: s.payments.method,
      reference: s.payments.reference,
      amountCents: s.payments.amountCents,
      receivedOn: s.payments.receivedOn,
      payerFirst: s.patients.firstName,
      payerLast: s.patients.lastName,
      carrier: s.carriers.name,
    })
    .from(s.payments)
    .innerJoin(s.patients, eq(s.patients.id, s.payments.guarantorId))
    .leftJoin(s.carriers, eq(s.carriers.id, s.payments.carrierId))
    .where(and(eq(s.payments.practiceId, ctx.practiceId), isNull(s.payments.depositId), isNull(s.payments.voidedAt)))
    .orderBy(asc(s.payments.receivedOn), asc(s.payments.id));
}

export function listDeposits(ctx: Ctx, limit = 30) {
  return ctx.db
    .select({ deposit: s.deposits, by: s.users.name })
    .from(s.deposits)
    .leftJoin(s.users, eq(s.users.id, s.deposits.createdBy))
    .where(eq(s.deposits.practiceId, ctx.practiceId))
    .orderBy(desc(s.deposits.depositedOn), desc(s.deposits.id))
    .limit(limit);
}

export async function getDeposit(ctx: Ctx, depositId: number) {
  const [d] = await ctx.db
    .select({ deposit: s.deposits, by: s.users.name })
    .from(s.deposits)
    .leftJoin(s.users, eq(s.users.id, s.deposits.createdBy))
    .where(and(eq(s.deposits.practiceId, ctx.practiceId), eq(s.deposits.id, depositId)));
  if (!d) return null;
  const items = await ctx.db
    .select({
      id: s.payments.id,
      source: s.payments.source,
      method: s.payments.method,
      reference: s.payments.reference,
      amountCents: s.payments.amountCents,
      receivedOn: s.payments.receivedOn,
      voidedAt: s.payments.voidedAt,
      payerFirst: s.patients.firstName,
      payerLast: s.patients.lastName,
      carrier: s.carriers.name,
    })
    .from(s.payments)
    .innerJoin(s.patients, eq(s.patients.id, s.payments.guarantorId))
    .leftJoin(s.carriers, eq(s.carriers.id, s.payments.carrierId))
    .where(and(eq(s.payments.practiceId, ctx.practiceId), eq(s.payments.depositId, depositId)))
    .orderBy(asc(s.payments.method), asc(s.payments.id));
  return { ...d, items };
}

// ---------------------------------------------------------------- statements

type FamilyEntry = { id: number; reversesId: number | null; postedOn: string; patient: string; description: string; amountCents: number };

async function familyEntries(ctx: Ctx, guarantorId: number): Promise<FamilyEntry[]> {
  return ctx.db
    .select({
      id: s.ledgerEntries.id,
      reversesId: s.ledgerEntries.reversesId,
      postedOn: s.ledgerEntries.postedOn,
      patient: s.patients.firstName,
      description: s.ledgerEntries.description,
      amountCents: s.ledgerEntries.amountCents,
    })
    .from(s.ledgerEntries)
    .innerJoin(s.patients, eq(s.patients.id, s.ledgerEntries.patientId))
    .where(and(eq(s.ledgerEntries.practiceId, ctx.practiceId), eq(s.ledgerEntries.guarantorId, guarantorId)))
    .orderBy(asc(s.ledgerEntries.postedOn), asc(s.ledgerEntries.id));
}

/** Insurance we still expect: open (unpaid, not void) claims for anyone on the account. */
export function pendingInsuranceByGuarantor(ctx: Ctx, guarantorIds?: number[]) {
  return pendingInsurance(ctx.db, ctx.practiceId, guarantorIds);
}

export async function lastStatementDates(ctx: Ctx, guarantorIds?: number[]) {
  const rows = await ctx.db
    .select({ guarantorId: s.statements.guarantorId, last: sql<string>`max(${s.statements.statementDate})::text` })
    .from(s.statements)
    .where(and(eq(s.statements.practiceId, ctx.practiceId), guarantorIds ? inArray(s.statements.guarantorId, guarantorIds) : undefined))
    .groupBy(s.statements.guarantorId);
  return new Map(rows.map((r) => [r.guarantorId, r.last]));
}

/** Compute (don't save) the statement this account would get today. */
export async function computeStatement(ctx: Ctx, guarantorId: number) {
  const entries = await familyEntries(ctx, guarantorId);
  const pending = (await pendingInsuranceByGuarantor(ctx, [guarantorId])).get(guarantorId) ?? 0;
  const last = (await lastStatementDates(ctx, [guarantorId])).get(guarantorId) ?? null;
  // a statement dated today replaces nothing: the period still starts at the previous one
  const lastBefore = last && last < ctx.today ? last : last === ctx.today ? await previousStatementDate(ctx, guarantorId) : null;
  // on a payment plan the statement asks for what the plan has due by the statement's due date
  const plan = await statementPlan(ctx.db, ctx.practiceId, guarantorId, ctx.today, addDays(ctx.today, ctx.practice.statementDueDays));
  return { ...buildStatement({ entries, statementDate: ctx.today, lastStatementDate: lastBefore, pendingInsuranceCents: pending, plan }), plan };
}

async function previousStatementDate(ctx: Ctx, guarantorId: number) {
  const [r] = await ctx.db
    .select({ d: s.statements.statementDate })
    .from(s.statements)
    .where(and(eq(s.statements.practiceId, ctx.practiceId), eq(s.statements.guarantorId, guarantorId), lt(s.statements.statementDate, ctx.today)))
    .orderBy(desc(s.statements.statementDate))
    .limit(1);
  return r?.d ?? null;
}

export type StatementCandidate = {
  guarantorId: number;
  name: string;
  chartNo: string;
  hasAddress: boolean;
  balanceCents: number;
  pendingInsuranceCents: number;
  amountDueCents: number;
  over90Cents: number;
  lastStatement: string | null;
  /** how a statement run sends it: the channels the account chose that can reach them, else print */
  delivery: "email" | "text" | "email+text" | "print";
  /** a chosen channel that won't work: why (e.g. "email bounced") */
  deliveryNote: string | null;
  /** on a payment plan: what it has past due (amount due counts the plan's installments, not its balance) */
  planPastDueCents: number | null;
};

/** Accounts that owe money, with what a statement would ask for. */
export async function statementCandidates(ctx: Ctx): Promise<StatementCandidate[]> {
  const balances = await ctx.db
    .select({ guarantorId: s.ledgerEntries.guarantorId, balance: sql<number>`sum(${s.ledgerEntries.amountCents})::int` })
    .from(s.ledgerEntries)
    .where(eq(s.ledgerEntries.practiceId, ctx.practiceId))
    .groupBy(s.ledgerEntries.guarantorId)
    .having(sql`sum(${s.ledgerEntries.amountCents}) > 0`);
  if (!balances.length) return [];
  const ids = balances.map((b) => b.guarantorId);
  const [people, pending, last, entries, blocked, optedOut, plans, held] = await Promise.all([
    ctx.db.select().from(s.patients).where(and(eq(s.patients.practiceId, ctx.practiceId), inArray(s.patients.id, ids))),
    pendingInsuranceByGuarantor(ctx, ids),
    lastStatementDates(ctx, ids),
    ctx.db
      .select({ guarantorId: s.ledgerEntries.guarantorId, amountCents: s.ledgerEntries.amountCents, postedOn: s.ledgerEntries.postedOn })
      .from(s.ledgerEntries)
      .where(and(eq(s.ledgerEntries.practiceId, ctx.practiceId), inArray(s.ledgerEntries.guarantorId, ids))),
    ctx.db.select({ email: s.emailSuppressions.email, reason: s.emailSuppressions.reason }).from(s.emailSuppressions).where(eq(s.emailSuppressions.practiceId, ctx.practiceId)),
    ctx.db.select({ phone: s.smsConversations.phone }).from(s.smsConversations).where(and(eq(s.smsConversations.practiceId, ctx.practiceId), isNotNull(s.smsConversations.optedOutAt))),
    activePlanSummaries(ctx.db, ctx.practiceId, ctx.today, ids),
    heldAccounts(ctx.db, ctx.practiceId),
  ]);
  const dueBy = statementWindow(ctx.today, addDays(ctx.today, ctx.practice.statementDueDays));
  const stopped = new Set(optedOut.map((c) => c.phone));
  const suppressed = new Map(blocked.map((b) => [b.email, b]));
  const byG = new Map<number, typeof entries>();
  for (const e of entries) byG.set(e.guarantorId, [...(byG.get(e.guarantorId) ?? []), e]);
  const byId = new Map(people.map((p) => [p.id, p]));
  return balances
    .filter((b) => !held.has(b.guarantorId)) // at a collection agency: the agency sends the bills
    .map((b) => {
      const p = byId.get(b.guarantorId)!;
      const pend = pending.get(b.guarantorId) ?? 0;
      const plan = plans.get(b.guarantorId);
      const planBal = plan ? Math.max(0, plan.state.balanceCents) : 0;
      const due = plan ? Math.max(0, Math.min(b.balance, planDueBy(plan.state, plan.rows, ctx.today, dueBy) + Math.max(0, b.balance - planBal - pend))) : Math.max(0, b.balance - pend);
      const mobile = toE164(p.phone);
      const emailNo = p.statementByEmail ? emailBlocker(p, p.email ? (suppressed.get(normalEmail(p.email)) ?? null) : null) : null;
      const textNo = p.statementByText ? textBlocker(p, mobile, !!mobile && stopped.has(mobile)) : null;
      const ways = [p.statementByEmail && !emailNo ? "email" : null, p.statementByText && !textNo ? "text" : null].filter(Boolean);
      return {
        delivery: (ways.length ? ways.join("+") : "print") as StatementCandidate["delivery"],
        deliveryNote: [emailNo, textNo].filter(Boolean).join("; ") || null, // each already says which ("email bounced", "texted STOP")
        guarantorId: b.guarantorId,
        name: `${p.lastName}, ${p.firstName}`,
        chartNo: p.chartNo,
        hasAddress: !!(p.address1 && p.city && p.zip),
        balanceCents: b.balance,
        pendingInsuranceCents: pend,
        amountDueCents: due,
        planPastDueCents: plan ? plan.state.pastDueCents : null,
        over90Cents: ageAccount(byG.get(b.guarantorId) ?? [], ctx.today).over90,
        lastStatement: last.get(b.guarantorId) ?? null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

const guarantor = alias(s.patients, "guarantor");

export async function getStatements(ctx: Ctx, where: { id: number } | { batch: string }) {
  return ctx.db
    .select({ statement: s.statements, guarantor })
    .from(s.statements)
    .innerJoin(guarantor, eq(guarantor.id, s.statements.guarantorId))
    .where(and(eq(s.statements.practiceId, ctx.practiceId), "id" in where ? eq(s.statements.id, where.id) : eq(s.statements.batch, where.batch)))
    .orderBy(asc(guarantor.lastName), asc(guarantor.firstName));
}

export async function recentStatementBatches(ctx: Ctx, limit = 12) {
  return ctx.db
    .select({
      batch: s.statements.batch,
      statementDate: sql<string>`max(${s.statements.statementDate})::text`,
      count: sql<number>`count(*)::int`,
      totalDue: sql<number>`sum(${s.statements.amountDueCents})::int`,
      by: sql<string>`max(${s.users.name})`,
      firstId: sql<number>`min(${s.statements.id})::int`,
      sent: sql<number>`count(*) filter (where ${s.statements.method} <> 'print')::int`,
      paid: sql<number>`(select count(distinct op.statement_id)::int from online_payments op where op.status = 'paid' and op.statement_id in (select st2.id from statements st2 where st2.batch is not distinct from ${s.statements.batch} and st2.practice_id = ${ctx.practiceId}))`,
      viewed: sql<number>`count(${s.statements.viewedAt})::int`,
    })
    .from(s.statements)
    .leftJoin(s.users, eq(s.users.id, s.statements.createdBy))
    .where(eq(s.statements.practiceId, ctx.practiceId))
    .groupBy(s.statements.batch)
    .orderBy(desc(sql`min(${s.statements.id})`))
    .limit(limit);
}

export function guarantorStatements(ctx: Ctx, guarantorId: number) {
  return ctx.db
    .select({
      id: s.statements.id,
      statementDate: s.statements.statementDate,
      amountDueCents: s.statements.amountDueCents,
      balanceCents: s.statements.balanceCents,
      method: s.statements.method,
      emailedTo: s.statements.emailedTo,
      paidOnlineCents: sql<number>`(select coalesce(sum(op.amount_cents), 0)::int from online_payments op where op.statement_id = "statements"."id" and op.status = 'paid')`,
      viewedAt: sql<string | null>`${s.statements.viewedAt}::text`,
    })
    .from(s.statements)
    .where(and(eq(s.statements.practiceId, ctx.practiceId), eq(s.statements.guarantorId, guarantorId)))
    .orderBy(desc(s.statements.id))
    .limit(10);
}

// ---------------------------------------------------------------- day sheet

const entryPatient = alias(s.patients, "entry_patient");

export async function daySheet(ctx: Ctx, from: string, to: string) {
  const where = and(eq(s.ledgerEntries.practiceId, ctx.practiceId), gte(s.ledgerEntries.postedOn, from), lte(s.ledgerEntries.postedOn, to));
  const [entries, [opening], received] = await Promise.all([
    ctx.db
      .select({
        id: s.ledgerEntries.id,
        kind: s.ledgerEntries.kind,
        amountCents: s.ledgerEntries.amountCents,
        postedOn: s.ledgerEntries.postedOn,
        description: s.ledgerEntries.description,
        method: s.ledgerEntries.method,
        reference: s.ledgerEntries.reference,
        reversesId: s.ledgerEntries.reversesId,
        paymentId: s.ledgerEntries.paymentId,
        guarantorId: s.ledgerEntries.guarantorId,
        patientId: entryPatient.id,
        patient: sql<string>`${entryPatient.lastName} || ', ' || ${entryPatient.firstName}`,
        chartNo: entryPatient.chartNo,
        providerId: s.providers.id,
        provider: s.providers.abbr,
        by: s.users.name,
        createdAt: s.ledgerEntries.createdAt,
      })
      .from(s.ledgerEntries)
      .innerJoin(entryPatient, eq(entryPatient.id, s.ledgerEntries.patientId))
      .leftJoin(s.providers, eq(s.providers.id, s.ledgerEntries.providerId))
      .leftJoin(s.users, eq(s.users.id, s.ledgerEntries.createdBy))
      .where(where)
      .orderBy(asc(s.ledgerEntries.postedOn), asc(s.ledgerEntries.id)),
    ctx.db
      .select({ total: sql<number>`coalesce(sum(${s.ledgerEntries.amountCents}), 0)::int` })
      .from(s.ledgerEntries)
      .where(and(eq(s.ledgerEntries.practiceId, ctx.practiceId), lt(s.ledgerEntries.postedOn, from))),
    // money actually taken in (not voided), by method — what the drawer and deposit should show
    ctx.db
      .select({
        source: s.payments.source,
        method: s.payments.method,
        count: sql<number>`count(*)::int`,
        total: sql<number>`sum(${s.payments.amountCents})::int`,
      })
      .from(s.payments)
      .where(and(eq(s.payments.practiceId, ctx.practiceId), gte(s.payments.receivedOn, from), lte(s.payments.receivedOn, to), isNull(s.payments.voidedAt)))
      .groupBy(s.payments.source, s.payments.method),
  ]);
  const sum = (pred: (e: (typeof entries)[number]) => boolean) => entries.filter(pred).reduce((a, e) => a + e.amountCents, 0);
  const totals = {
    charges: sum((e) => e.kind === "charge"),
    patientPayments: sum((e) => e.kind === "payment"),
    insurancePayments: sum((e) => e.kind === "insurance_payment"),
    creditAdjustments: sum((e) => e.kind === "adjustment" && e.amountCents < 0),
    debitAdjustments: sum((e) => e.kind === "adjustment" && e.amountCents > 0),
    refunds: sum((e) => e.kind === "refund"),
  };
  const net = entries.reduce((a, e) => a + e.amountCents, 0);
  const byProvider = new Map<string, { procedures: number; cents: number }>();
  for (const e of entries.filter((x) => x.kind === "charge")) {
    const k = e.provider ?? "—";
    const v = byProvider.get(k) ?? { procedures: 0, cents: 0 };
    v.procedures += e.reversesId ? -1 : 1;
    v.cents += e.amountCents;
    byProvider.set(k, v);
  }
  return {
    entries,
    totals,
    openingCents: opening.total,
    netCents: net,
    closingCents: opening.total + net,
    byProvider: [...byProvider.entries()].map(([provider, v]) => ({ provider, ...v })).sort((a, b) => a.provider.localeCompare(b.provider)),
    received,
  };
}

