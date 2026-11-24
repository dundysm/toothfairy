"use server";

import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { schema as s } from "@/db";
import { allocatePayment, openChargesByPatient, type MemberDebt, type SplitRequest } from "@/lib/allocate";
import { addDays, formatDate, isISODate } from "@/lib/dates";
import { money, parseMoney } from "@/lib/money";
import { assertOpen, audit, requirePermission, type Ctx } from "@/lib/session";
import { computeStatement } from "@/server/billing";
import { publicBaseUrl } from "@/server/recall";
import { chosenChannels, deliveryBlockers, sendStatement } from "@/db/estatements";
import { planShare, runPlanCharges, settlePlan } from "@/db/payment-plans";
import { heldAccounts } from "@/db/collections";

/*
 * Billing office: receiving payments (split across the family), voiding them,
 * adjustments, refunds, deposits, statements, and end-of-day close.
 * Same rules as everywhere: tenant check, validate, mutate, audit, refresh.
 */

export type BillingResult = { ok: true; id?: number; batch?: string; count?: number; sent?: number; problems?: string[] } | { ok: false; error: string };

const id = z.coerce.number().int().positive();
const isoDate = z.string().refine(isISODate, "Enter a valid date");
const METHODS = ["cash", "check", "card", "eft", "other"] as const;

function fail(e: unknown): BillingResult {
  unstable_rethrow(e);
  if (e instanceof z.ZodError) return { ok: false, error: e.issues[0].message };
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

function amount(v: unknown, label = "Amount"): number {
  const c = parseMoney(typeof v === "string" ? v : String(v ?? ""));
  if (!c) throw new Error(`${label}: enter an amount greater than zero, like 120 or 120.50`);
  return c;
}

async function ownPatient(ctx: Ctx, patientId: number) {
  const [p] = await ctx.db.select().from(s.patients).where(and(eq(s.patients.practiceId, ctx.practiceId), eq(s.patients.id, patientId)));
  if (!p) throw new Error("Patient not found");
  return p;
}

/** Everyone on the guarantor's account (the guarantor included). */
async function familyIds(ctx: Ctx, guarantorId: number) {
  const rows = await ctx.db
    .select({ id: s.patients.id })
    .from(s.patients)
    .where(and(eq(s.patients.practiceId, ctx.practiceId), or(eq(s.patients.guarantorId, guarantorId), eq(s.patients.id, guarantorId))));
  return new Set(rows.map((r) => r.id));
}

async function familyBalance(ctx: Ctx, guarantorId: number) {
  const [r] = await ctx.db
    .select({ total: sql<number>`coalesce(sum(${s.ledgerEntries.amountCents}), 0)::int` })
    .from(s.ledgerEntries)
    .where(and(eq(s.ledgerEntries.practiceId, ctx.practiceId), eq(s.ledgerEntries.guarantorId, guarantorId)));
  return r.total;
}

// ---------------------------------------------------------------- receive a payment

const receiveInput = z.object({
  patientId: id, // the patient in hand: decides the account, and takes any leftover credit
  source: z.enum(["patient", "insurance"]).default("patient"),
  method: z.enum(METHODS),
  reference: z.string().trim().max(60).optional(),
  amount: z.string(),
  receivedOn: isoDate,
  split: z.enum(["auto", "one", "custom"]).default("auto"),
  custom: z.array(z.object({ patientId: id, amount: z.string() })).optional(),
  /** how much counts toward the account's payment plan (blank = worked out: what the plan has due first) */
  towardPlan: z.string().optional(),
});

export async function receivePayment(input: z.input<typeof receiveInput>): Promise<BillingResult> {
  try {
    const ctx = await requirePermission("ledger.post");
    const p = receiveInput.parse(input);
    const total = amount(p.amount);
    assertOpen(ctx, p.receivedOn);
    if (p.receivedOn > ctx.today) throw new Error("A payment can't be dated in the future");
    if (p.method === "check" && !p.reference) throw new Error("Enter the check number");

    const patient = await ownPatient(ctx, p.patientId);
    const guarantorId = patient.guarantorId ?? patient.id;
    const family = await familyIds(ctx, guarantorId);

    let req: SplitRequest;
    let members: MemberDebt[] = [];
    if (p.split === "one") req = { mode: "one", patientId: patient.id };
    else if (p.split === "custom") {
      const rows = (p.custom ?? []).filter((c) => c.amount.trim() !== "" && c.amount.trim() !== "0");
      for (const r of rows) if (!family.has(r.patientId)) throw new Error("Split includes someone who isn't on this account");
      req = { mode: "custom", amounts: rows.map((r) => ({ patientId: r.patientId, cents: amount(r.amount, "Split amount") })) };
    } else {
      const entries = await ctx.db
        .select({ patientId: s.ledgerEntries.patientId, amountCents: s.ledgerEntries.amountCents, postedOn: s.ledgerEntries.postedOn })
        .from(s.ledgerEntries)
        .where(and(eq(s.ledgerEntries.practiceId, ctx.practiceId), eq(s.ledgerEntries.guarantorId, guarantorId)));
      members = openChargesByPatient(entries);
      req = { mode: "auto", fallbackPatientId: patient.id };
    }
    return await savePayment(ctx, p, total, guarantorId, allocatePayment(total, members, req));
  } catch (e) {
    return fail(e);
  }
}

async function savePayment(ctx: Ctx, p: z.output<typeof receiveInput>, total: number, guarantorId: number, allocs: { patientId: number; cents: number }[]): Promise<BillingResult> {
  // payment plan: the part of this payment that counts toward it
  const share = p.source === "patient" ? await planShare(ctx.db, ctx.practiceId, guarantorId, total, ctx.today) : null;
  let planCents = share?.planCents ?? 0;
  if (share && p.towardPlan != null && p.towardPlan.trim() !== "") {
    const typed = parseMoney(p.towardPlan.trim());
    if (typed == null) throw new Error("Toward the payment plan: enter an amount, like 100 or 100.50");
    if (typed > total) throw new Error("The part toward the payment plan can't be more than the payment");
    if (typed > Math.max(0, share.state.balanceCents)) throw new Error(`Only ${money(Math.max(0, share.state.balanceCents))} is left on the payment plan`);
    planCents = typed;
  }
  const kind = p.source === "insurance" ? "insurance_payment" : "payment";
  const label = p.source === "insurance" ? "Insurance payment" : "Patient payment";
  const paymentId = await ctx.db.transaction(async (tx) => {
    const [pay] = await tx
      .insert(s.payments)
      .values({
        practiceId: ctx.practiceId,
        source: p.source,
        guarantorId,
        method: p.method,
        reference: p.reference || null,
        amountCents: total,
        receivedOn: p.receivedOn,
        paymentPlanId: share && planCents > 0 ? share.planId : null,
        planCents: share ? planCents : 0,
        createdBy: ctx.user.id,
      })
      .returning({ id: s.payments.id });
    for (const a of allocs) {
      await tx.insert(s.ledgerEntries).values({
        practiceId: ctx.practiceId,
        patientId: a.patientId,
        guarantorId,
        kind,
        amountCents: -a.cents,
        postedOn: p.receivedOn,
        description: allocs.length > 1 ? `${label} (${money(a.cents)} of ${money(total)})` : label,
        method: p.method,
        reference: p.reference || null,
        paymentId: pay.id,
        createdBy: ctx.user.id,
      });
    }
    return pay.id;
  });
  if (share && planCents > 0) await settlePlan(ctx.db, share.planId, ctx.today);
  await audit(ctx, "receive", "payment", paymentId, { amountCents: total, method: p.method, split: allocs, ...(share && planCents > 0 ? { paymentPlanId: share.planId, planCents } : {}) });
  refresh();
  return { ok: true, id: paymentId };
}

/** Void a payment (keyed wrong, bounced check, card chargeback): reverses every allocation today. */
export async function voidPayment(paymentId: number, reason: string): Promise<BillingResult> {
  try {
    const ctx = await requirePermission("ledger.reverse");
    const why = z.string().trim().min(3, "Say why the payment is being voided").max(200).parse(reason);
    const [pay] = await ctx.db.select().from(s.payments).where(and(eq(s.payments.practiceId, ctx.practiceId), eq(s.payments.id, id.parse(paymentId))));
    if (!pay) throw new Error("Payment not found");
    if (pay.voidedAt) throw new Error("Already voided");
    if (pay.claimId) throw new Error(`This is the payment on claim #${pay.claimId} — open the claim and use Undo payment`);
    assertOpen(ctx, ctx.today);
    const rows = await ctx.db.select().from(s.ledgerEntries).where(eq(s.ledgerEntries.paymentId, pay.id));
    const reversed = new Set(rows.map((r) => r.reversesId).filter(Boolean));
    await ctx.db.transaction(async (tx) => {
      for (const r of rows) {
        if (r.reversesId || reversed.has(r.id)) continue;
        await tx.insert(s.ledgerEntries).values({
          practiceId: ctx.practiceId,
          patientId: r.patientId,
          guarantorId: r.guarantorId,
          kind: r.kind,
          amountCents: -r.amountCents,
          postedOn: ctx.today,
          description: `Void: ${r.description} — ${why}`,
          method: r.method,
          reference: r.reference,
          paymentId: pay.id,
          reversesId: r.id,
          createdBy: ctx.user.id,
        });
      }
      await tx.update(s.payments).set({ voidedAt: new Date(), voidedBy: ctx.user.id, voidReason: why }).where(eq(s.payments.id, pay.id));
    });
    if (pay.paymentPlanId) await settlePlan(ctx.db, pay.paymentPlanId, ctx.today);
    await audit(ctx, "void", "payment", pay.id, { reason: why, amountCents: pay.amountCents, deposited: !!pay.depositId });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- adjustments + refunds

const adjustmentInput = z.object({
  patientId: id,
  direction: z.enum(["credit", "debit"]),
  amount: z.string(),
  reason: z.string().trim().min(1, "Give a reason").max(120),
  postedOn: isoDate,
});

export async function postAdjustment(_prev: BillingResult | null, form: FormData): Promise<BillingResult> {
  try {
    const ctx = await requirePermission("ledger.post");
    const a = adjustmentInput.parse(Object.fromEntries(form.entries()));
    const cents = amount(a.amount);
    assertOpen(ctx, a.postedOn);
    const patient = await ownPatient(ctx, a.patientId);
    const [row] = await ctx.db
      .insert(s.ledgerEntries)
      .values({
        practiceId: ctx.practiceId,
        patientId: patient.id,
        guarantorId: patient.guarantorId ?? patient.id,
        kind: "adjustment",
        amountCents: a.direction === "credit" ? -cents : cents,
        postedOn: a.postedOn,
        description: a.reason,
        createdBy: ctx.user.id,
      })
      .returning();
    await audit(ctx, "create", "ledger_entry", row.id, { kind: "adjustment", amountCents: row.amountCents });
    refresh();
    return { ok: true, id: row.id };
  } catch (e) {
    return fail(e);
  }
}

const refundInput = z.object({
  patientId: id,
  amount: z.string(),
  method: z.enum(METHODS),
  reference: z.string().trim().max(60).optional(),
  reason: z.string().trim().max(120).optional(),
  postedOn: isoDate,
});

/** Give money back out of a credit balance. Can't refund more than the account's credit. */
export async function refundCredit(_prev: BillingResult | null, form: FormData): Promise<BillingResult> {
  try {
    const ctx = await requirePermission("ledger.reverse");
    const r = refundInput.parse(Object.fromEntries(form.entries()));
    const cents = amount(r.amount);
    assertOpen(ctx, r.postedOn);
    const patient = await ownPatient(ctx, r.patientId);
    const guarantorId = patient.guarantorId ?? patient.id;
    const credit = -(await familyBalance(ctx, guarantorId));
    if (credit <= 0) throw new Error("This account has no credit balance to refund");
    if (cents > credit) throw new Error(`The account only has ${money(credit)} of credit`);
    const [row] = await ctx.db
      .insert(s.ledgerEntries)
      .values({
        practiceId: ctx.practiceId,
        patientId: patient.id,
        guarantorId,
        kind: "refund",
        amountCents: cents,
        postedOn: r.postedOn,
        description: r.reason ? `Refund — ${r.reason}` : "Refund of credit balance",
        method: r.method,
        reference: r.reference || null,
        createdBy: ctx.user.id,
      })
      .returning();
    await audit(ctx, "refund", "ledger_entry", row.id, { amountCents: cents, method: r.method });
    refresh();
    return { ok: true, id: row.id };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- deposits

export async function createDeposit(input: { paymentIds: number[]; depositedOn: string; note?: string }): Promise<BillingResult> {
  try {
    const ctx = await requirePermission("ledger.post");
    const ids = z.array(id).min(1, "Pick at least one payment").parse(input.paymentIds);
    const depositedOn = isoDate.parse(input.depositedOn);
    const note = z.string().trim().max(200).optional().parse(input.note) || null;
    const rows = await ctx.db
      .select()
      .from(s.payments)
      .where(and(eq(s.payments.practiceId, ctx.practiceId), inArray(s.payments.id, ids)));
    if (rows.length !== new Set(ids).size) throw new Error("Some payments were not found");
    if (rows.some((r) => r.voidedAt)) throw new Error("A voided payment can't be deposited");
    if (rows.some((r) => r.depositId)) throw new Error("Some of these payments are already on a deposit — refresh the page");
    const total = rows.reduce((a, r) => a + r.amountCents, 0);
    const depositId = await ctx.db.transaction(async (tx) => {
      const [d] = await tx
        .insert(s.deposits)
        .values({ practiceId: ctx.practiceId, depositedOn, totalCents: total, itemCount: rows.length, note, createdBy: ctx.user.id })
        .returning({ id: s.deposits.id });
      // the isNull guard makes a double submit fail instead of moving payments between deposits
      const moved = await tx
        .update(s.payments)
        .set({ depositId: d.id })
        .where(and(inArray(s.payments.id, ids), isNull(s.payments.depositId), isNull(s.payments.voidedAt)))
        .returning({ id: s.payments.id });
      if (moved.length !== rows.length) throw new Error("Payments changed while you were working — refresh and try again");
      return d.id;
    });
    await audit(ctx, "create", "deposit", depositId, { totalCents: total, items: rows.length });
    refresh();
    return { ok: true, id: depositId };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- statements

async function saveStatement(ctx: Ctx, guarantorId: number, batch: string, message: string | null) {
  // payment plan interest / late fees that have come due go on before the statement is made
  await runPlanCharges(ctx.db, ctx.practice, ctx.today, ctx.user.id, [guarantorId]);
  const calc = await computeStatement(ctx, guarantorId);
  const [row] = await ctx.db
    .insert(s.statements)
    .values({
      practiceId: ctx.practiceId,
      guarantorId,
      batch,
      statementDate: ctx.today,
      dueDate: addDays(ctx.today, ctx.practice.statementDueDays),
      periodStart: calc.periodStart,
      previousBalanceCents: calc.previousBalanceCents,
      balanceCents: calc.balanceCents,
      pendingInsuranceCents: calc.pendingInsuranceCents,
      amountDueCents: calc.amountDueCents,
      aging: calc.aging,
      lines: calc.lines,
      plan: calc.plan,
      message,
      createdBy: ctx.user.id,
    })
    .returning({ id: s.statements.id });
  return row.id;
}

/** One statement for one account (from the ledger). */
export async function generateStatement(guarantorId: number): Promise<BillingResult> {
  try {
    const ctx = await requirePermission("ledger.post");
    const g = await ownPatient(ctx, id.parse(guarantorId));
    if ((g.guarantorId ?? g.id) !== g.id) throw new Error("Statements go to the account's guarantor");
    const sid = await saveStatement(ctx, g.id, randomUUID(), ctx.practice.statementMessage);
    await audit(ctx, "create", "statement", sid, { guarantorId: g.id });
    refresh();
    return { ok: true, id: sid };
  } catch (e) {
    return fail(e);
  }
}

/** Email or text a statement now: a new one for the account (from the ledger), or a saved one again (statementId). */
export async function sendStatementNow(input: { guarantorId?: number; statementId?: number; channel: "email" | "text" }): Promise<BillingResult> {
  try {
    const ctx = await requirePermission("ledger.post");
    const channel = z.enum(["email", "text"]).parse(input.channel);
    let sid: number;
    if (input.statementId) {
      const [st] = await ctx.db.select({ id: s.statements.id }).from(s.statements).where(and(eq(s.statements.practiceId, ctx.practiceId), eq(s.statements.id, id.parse(input.statementId))));
      if (!st) throw new Error("Statement not found");
      sid = st.id;
    } else {
      const g = await ownPatient(ctx, id.parse(input.guarantorId));
      if ((g.guarantorId ?? g.id) !== g.id) throw new Error("Statements go to the account's guarantor");
      const blocker = (await deliveryBlockers(ctx.db, ctx.practiceId, g))[channel];
      if (blocker) throw new Error(`Can't ${channel} this statement: ${blocker}`);
      sid = await saveStatement(ctx, g.id, randomUUID(), ctx.practice.statementMessage);
      await audit(ctx, "create", "statement", sid, { guarantorId: g.id });
    }
    const r = await sendStatement(ctx.db, ctx.practice, sid, { channels: [channel], userId: ctx.user.id, baseUrl: await publicBaseUrl() });
    if (!r.ok) throw new Error(r.errors[0] ?? "Couldn't send");
    await audit(ctx, channel === "email" ? "email" : "text", "statement", sid, { communicationIds: r.communicationIds });
    refresh();
    return { ok: true, id: sid };
  } catch (e) {
    return fail(e);
  }
}

/** Statement run: one batch. Accounts that chose emailed or texted statements get a link; the rest are printed together. */
export async function runStatements(input: { guarantorIds: number[]; message?: string }): Promise<BillingResult> {
  try {
    const ctx = await requirePermission("ledger.post");
    const ids = [...new Set(z.array(id).min(1, "Pick at least one account").max(2000).parse(input.guarantorIds))];
    const message = z.string().trim().max(500).optional().parse(input.message) || null;
    const owned = await ctx.db
      .select({ id: s.patients.id, statementByEmail: s.patients.statementByEmail, statementByText: s.patients.statementByText })
      .from(s.patients)
      .where(and(eq(s.patients.practiceId, ctx.practiceId), inArray(s.patients.id, ids)));
    if (owned.length !== ids.length) throw new Error("Some accounts were not found");
    const held = await heldAccounts(ctx.db, ctx.practiceId);
    if (ids.some((g) => held.has(g))) throw new Error("Some of these accounts are at a collection agency — their statements are on hold");
    const batch = randomUUID();
    const byId = new Map(owned.map((o) => [o.id, o]));
    const baseUrl = await publicBaseUrl();
    let sent = 0;
    const problems: string[] = [];
    for (const g of ids) {
      const sid = await saveStatement(ctx, g, batch, message);
      const channels = chosenChannels(byId.get(g)!);
      if (!channels.length) continue;
      const r = await sendStatement(ctx.db, ctx.practice, sid, { channels, userId: ctx.user.id, baseUrl });
      if (r.ok) sent++;
      problems.push(...r.errors);
    }
    await audit(ctx, "run", "statements", null, { batch, count: ids.length, sent, problems: problems.length });
    refresh();
    return { ok: true, batch, count: ids.length, sent, problems };
  } catch (e) {
    return fail(e);
  }
}

const statementSettings = z.object({
  statementMessage: z.string().trim().max(500),
  statementDueDays: z.coerce.number().int().min(0, "Due days can't be negative").max(90, "Due within 90 days at most"),
});

export async function saveStatementSettings(_prev: BillingResult | null, form: FormData): Promise<BillingResult> {
  try {
    const ctx = await requirePermission("practice.manage");
    const v = statementSettings.parse(Object.fromEntries(form.entries()));
    await ctx.db
      .update(s.practices)
      .set({ statementMessage: v.statementMessage || null, statementDueDays: v.statementDueDays })
      .where(eq(s.practices.id, ctx.practiceId));
    await audit(ctx, "update", "practice", ctx.practiceId, { statementDueDays: v.statementDueDays });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- end-of-day close

/** Lock the books through a date: nothing can be posted on or before it afterwards. */
export async function closeBooks(through: string): Promise<BillingResult> {
  try {
    const ctx = await requirePermission("ledger.close");
    const d = isoDate.parse(through);
    if (d > ctx.today) throw new Error("You can't close a day that hasn't happened yet");
    const current = ctx.practice.closedThrough;
    if (current && d <= current) throw new Error(`Already closed through ${formatDate(current)}`);
    await ctx.db.update(s.practices).set({ closedThrough: d }).where(eq(s.practices.id, ctx.practiceId));
    await audit(ctx, "close_books", "practice", ctx.practiceId, { from: current, through: d });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Owner only: move the close date back (to fix a mistake in a closed day). Audited. */
export async function reopenBooks(through: string | null): Promise<BillingResult> {
  try {
    const ctx = await requirePermission("practice.manage");
    const d = through ? isoDate.parse(through) : null;
    const current = ctx.practice.closedThrough;
    if (!current) throw new Error("Nothing is closed");
    if (d && d >= current) throw new Error("Pick a date before the current close date");
    await ctx.db.update(s.practices).set({ closedThrough: d }).where(eq(s.practices.id, ctx.practiceId));
    await audit(ctx, "reopen_books", "practice", ctx.practiceId, { from: current, to: d });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
