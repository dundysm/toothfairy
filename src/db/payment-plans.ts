import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import * as s from "./schema";
import type { AnyDb } from "./recall-setup";
import { addDays, formatDate } from "../lib/dates";
import { money } from "../lib/money";
import {
  amortize,
  checkTerms,
  disclosure,
  dueDate,
  planChargesDue,
  planDueBy,
  statementWindow,
  planState,
  splitTowardPlan,
  PlanError,
  type PlanCharge,
  type PlanState,
  type PlanTerms,
  type ScheduleRow,
} from "../lib/payment-plan";

/*
 * Payment plans in the database: setting one up, what's been paid toward it,
 * posting its interest and late fees as they come due (idempotent: each
 * charge has a key, see ledger_entries.charge_key), and where it stands.
 */

export type Plan = typeof s.paymentPlans.$inferSelect;
type Practice = typeof s.practices.$inferSelect;

export const termsOf = (p: Plan): PlanTerms => ({
  principalCents: p.principalCents,
  aprBps: p.aprBps,
  installmentCents: p.installmentCents,
  installments: p.installments,
  frequency: p.frequency,
  firstDueOn: p.firstDueOn,
  graceDays: p.graceDays,
  lateFeeCents: p.lateFeeCents,
});

export type PlanSummary = {
  plan: Plan;
  terms: PlanTerms;
  rows: ScheduleRow[];
  state: PlanState;
  payments: { paymentId: number; on: string; cents: number; amountCents: number; method: string; reference: string | null }[];
  charges: { id: number; postedOn: string; description: string; amountCents: number; key: string | null; reversed: boolean; isReversal: boolean }[];
  interestCents: number;
  feesCents: number;
  /** charge keys on the ledger -> net cents (0 once reversed) */
  posted: Map<string, number>;
};

/** Where each plan stands, in three queries however many plans. */
export async function summarizePlans(db: AnyDb, plans: Plan[], today: string): Promise<Map<number, PlanSummary>> {
  const out = new Map<number, PlanSummary>();
  if (!plans.length) return out;
  const ids = plans.map((p) => p.id);
  const [pays, ledger] = await Promise.all([
    db
      .select({ planId: s.payments.paymentPlanId, paymentId: s.payments.id, on: s.payments.receivedOn, cents: s.payments.planCents, amountCents: s.payments.amountCents, method: s.payments.method, reference: s.payments.reference })
      .from(s.payments)
      .where(and(inArray(s.payments.paymentPlanId, ids), isNull(s.payments.voidedAt), sql`${s.payments.planCents} > 0`))
      .orderBy(asc(s.payments.receivedOn), asc(s.payments.id)),
    db
      .select({ id: s.ledgerEntries.id, planId: s.ledgerEntries.paymentPlanId, postedOn: s.ledgerEntries.postedOn, description: s.ledgerEntries.description, amountCents: s.ledgerEntries.amountCents, key: s.ledgerEntries.chargeKey, reversesId: s.ledgerEntries.reversesId })
      .from(s.ledgerEntries)
      .where(inArray(s.ledgerEntries.paymentPlanId, ids))
      .orderBy(asc(s.ledgerEntries.postedOn), asc(s.ledgerEntries.id)),
  ]);
  const keyOf = new Map(ledger.map((l) => [l.id, l.key]));
  const reversed = new Set(ledger.map((l) => l.reversesId).filter((x): x is number => x != null));
  for (const plan of plans) {
    const terms = termsOf(plan);
    const rows = amortize(terms);
    const mine = ledger.filter((l) => l.planId === plan.id);
    const posted = new Map<string, number>();
    let interestCents = 0;
    let feesCents = 0;
    for (const l of mine) {
      const key = l.key ?? (l.reversesId ? keyOf.get(l.reversesId) : null) ?? null;
      if (key) posted.set(key, (posted.get(key) ?? 0) + l.amountCents);
      if (key?.includes(":late:")) feesCents += l.amountCents;
      else interestCents += l.amountCents;
    }
    const payments = pays.filter((p) => p.planId === plan.id).map(({ planId: _p, ...p }) => p);
    const state = planState(terms, rows, { payments, interestCents, feesCents }, today);
    out.set(plan.id, {
      plan,
      terms,
      rows,
      state,
      payments,
      charges: mine.map((l) => ({ id: l.id, postedOn: l.postedOn, description: l.description, amountCents: l.amountCents, key: l.key, reversed: reversed.has(l.id), isReversal: l.reversesId != null })),
      interestCents,
      feesCents,
      posted,
    });
  }
  return out;
}

export async function summarizePlan(db: AnyDb, plan: Plan, today: string) {
  return (await summarizePlans(db, [plan], today)).get(plan.id)!;
}

export async function activePlan(db: AnyDb, practiceId: number, guarantorId: number) {
  const [p] = await db
    .select()
    .from(s.paymentPlans)
    .where(and(eq(s.paymentPlans.practiceId, practiceId), eq(s.paymentPlans.guarantorId, guarantorId), eq(s.paymentPlans.status, "active")));
  return p ?? null;
}

/** Active plans (all, or for some accounts) with where each stands, keyed by guarantor. */
export async function activePlanSummaries(db: AnyDb, practiceId: number, today: string, guarantorIds?: number[]) {
  if (guarantorIds && !guarantorIds.length) return new Map<number, PlanSummary>();
  const plans = await db
    .select()
    .from(s.paymentPlans)
    .where(and(eq(s.paymentPlans.practiceId, practiceId), eq(s.paymentPlans.status, "active"), guarantorIds ? inArray(s.paymentPlans.guarantorId, guarantorIds) : undefined));
  const sums = await summarizePlans(db, plans, today);
  return new Map([...sums.values()].map((x) => [x.plan.guarantorId, x]));
}

export async function accountBalance(db: AnyDb, practiceId: number, guarantorId: number) {
  const [r] = await db
    .select({ total: sql<number>`coalesce(sum(${s.ledgerEntries.amountCents}), 0)::int` })
    .from(s.ledgerEntries)
    .where(and(eq(s.ledgerEntries.practiceId, practiceId), eq(s.ledgerEntries.guarantorId, guarantorId)));
  return r.total;
}

export type NewPlan = PlanTerms & { startedOn: string; note?: string | null };

/** Set up a plan for part (or all) of an account's balance. */
export async function createPlan(db: AnyDb, practiceId: number, guarantorId: number, input: NewPlan, userId: number | null) {
  if (await activePlan(db, practiceId, guarantorId)) throw new PlanError("This account already has a payment plan. Cancel it first to set up a new one.");
  if (input.firstDueOn < input.startedOn) throw new PlanError("The first payment can't be due before the agreement date");
  if (input.firstDueOn > addDays(input.startedOn, 120)) throw new PlanError("The first payment should be due within 4 months");
  const balance = await accountBalance(db, practiceId, guarantorId);
  const rows = checkTerms(input, balance);
  const [plan] = await db
    .insert(s.paymentPlans)
    .values({
      practiceId,
      guarantorId,
      principalCents: input.principalCents,
      aprBps: input.aprBps,
      installmentCents: input.installmentCents,
      installments: rows.length,
      frequency: input.frequency,
      startedOn: input.startedOn,
      firstDueOn: input.firstDueOn,
      lateFeeCents: input.lateFeeCents,
      graceDays: input.graceDays,
      note: input.note || null,
      disclosure: disclosure(input.principalCents, input.aprBps, rows),
      createdBy: userId,
    })
    .returning();
  return plan;
}

/** Keep status in step with the balance: paid off -> completed; a voided payment can make it active again. */
export async function settlePlan(db: AnyDb, planId: number, today: string, now = new Date()) {
  const [plan] = await db.select().from(s.paymentPlans).where(eq(s.paymentPlans.id, planId));
  if (!plan || plan.status === "cancelled") return plan ?? null;
  const { state } = await summarizePlan(db, plan, today);
  if (plan.status === "active" && state.paidOff) {
    const [p] = await db.update(s.paymentPlans).set({ status: "completed", endedAt: now, endReason: "Paid off" }).where(eq(s.paymentPlans.id, plan.id)).returning();
    return p;
  }
  if (plan.status === "completed" && !state.paidOff && !(await activePlan(db, plan.practiceId, plan.guarantorId))) {
    const [p] = await db.update(s.paymentPlans).set({ status: "active", endedAt: null, endReason: null }).where(eq(s.paymentPlans.id, plan.id)).returning();
    return p;
  }
  return plan;
}

function chargeText(c: PlanCharge, plan: Plan) {
  const due = formatDate(dueDate(plan.firstDueOn, plan.frequency, c.n - 1));
  if (c.kind === "late") return `Late fee — payment plan payment ${c.n} (due ${due})`;
  return c.n <= plan.installments ? `Payment plan interest — payment ${c.n} of ${plan.installments}` : `Payment plan interest — past the last payment (${due})`;
}

/** Post a plan's interest and late fees that have come due. Safe to run any number of times. */
export async function postPlanCharges(db: AnyDb, practice: Pick<Practice, "id" | "closedThrough">, plan: Plan, today: string, userId: number | null) {
  if (plan.status !== "active") return [];
  const sum = await summarizePlan(db, plan, today);
  const due = planChargesDue(plan.id, sum.terms, sum.rows, sum.payments, sum.posted, today);
  const posted: (PlanCharge & { postedOn: string })[] = [];
  for (const c of due) {
    // a charge that fell on a closed day goes on the first open day
    const postedOn = practice.closedThrough && c.chargeOn <= practice.closedThrough ? addDays(practice.closedThrough, 1) : c.chargeOn;
    if (postedOn > today) continue;
    const rows = await db
      .insert(s.ledgerEntries)
      .values({
        practiceId: practice.id,
        patientId: plan.guarantorId,
        guarantorId: plan.guarantorId,
        kind: "adjustment",
        amountCents: c.cents,
        postedOn,
        description: chargeText(c, plan),
        paymentPlanId: plan.id,
        chargeKey: c.key,
        createdBy: userId,
      })
      .onConflictDoNothing()
      .returning({ id: s.ledgerEntries.id });
    if (rows.length) posted.push({ ...c, postedOn });
  }
  if (posted.length) {
    await db.insert(s.auditEvents).values({
      practiceId: practice.id,
      userId,
      actor: userId ? "Staff" : "Payment plans (automatic)",
      action: "post_plan_charges",
      entity: "payment_plan",
      entityId: plan.id,
      data: { charges: posted.map((c) => ({ key: c.key, cents: c.cents, postedOn: c.postedOn })) },
    });
  }
  return posted;
}

/** Every active plan in the practice (the daily job, statement runs, the Payment plans page). */
export async function runPlanCharges(db: AnyDb, practice: Pick<Practice, "id" | "closedThrough">, today: string, userId: number | null, guarantorIds?: number[]) {
  const plans = await db
    .select()
    .from(s.paymentPlans)
    .where(and(eq(s.paymentPlans.practiceId, practice.id), eq(s.paymentPlans.status, "active"), guarantorIds ? inArray(s.paymentPlans.guarantorId, guarantorIds.length ? guarantorIds : [-1]) : undefined));
  let charges = 0;
  let cents = 0;
  for (const p of plans) {
    const posted = await postPlanCharges(db, practice, p, today, userId);
    charges += posted.length;
    cents += posted.reduce((a, c) => a + c.cents, 0);
  }
  return { plans: plans.length, charges, cents };
}

/** Charges a run would post now, without posting them (the Payment plans page button). */
export async function pendingPlanCharges(db: AnyDb, practiceId: number, today: string) {
  const sums = await activePlanSummaries(db, practiceId, today);
  let count = 0;
  let cents = 0;
  for (const x of sums.values()) {
    for (const c of planChargesDue(x.plan.id, x.terms, x.rows, x.payments, x.posted, today)) {
      count++;
      cents += c.cents;
    }
  }
  return { count, cents };
}

/** How much of a payment should count toward the account's plan (none if no plan). */
export async function planShare(db: AnyDb, practiceId: number, guarantorId: number, amountCents: number, today: string) {
  const plan = await activePlan(db, practiceId, guarantorId);
  if (!plan) return null;
  const { state } = await summarizePlan(db, plan, today);
  const balance = await accountBalance(db, practiceId, guarantorId);
  const planCents = splitTowardPlan(amountCents, {
    planDueNowCents: state.pastDueCents + (state.nextDue?.cents ?? 0),
    planBalanceCents: Math.max(0, state.balanceCents),
    otherBalanceCents: balance - Math.max(0, state.balanceCents),
  });
  return { planId: plan.id, planCents, state };
}

/** The plan box on a statement (amount due counts what the plan asks for by the due date, not its whole balance). */
export async function statementPlan(db: AnyDb, practiceId: number, guarantorId: number, today: string, dueOn: string): Promise<s.StatementPlan | null> {
  const plan = await activePlan(db, practiceId, guarantorId);
  if (!plan) return null;
  const sum = await summarizePlan(db, plan, today);
  if (sum.state.balanceCents <= 0) return null;
  return {
    planId: plan.id,
    installmentCents: plan.installmentCents,
    frequency: plan.frequency,
    nextDueOn: sum.state.nextDue?.dueOn ?? null,
    pastDueCents: sum.state.pastDueCents,
    dueNowCents: planDueBy(sum.state, sum.rows, today, statementWindow(today, dueOn)),
    balanceCents: sum.state.balanceCents,
  };
}

/** Plans for one account, newest first (the ledger and patient header). */
export function accountPlans(db: AnyDb, practiceId: number, guarantorId: number) {
  return db
    .select()
    .from(s.paymentPlans)
    .where(and(eq(s.paymentPlans.practiceId, practiceId), eq(s.paymentPlans.guarantorId, guarantorId)))
    .orderBy(desc(s.paymentPlans.id));
}

/** "$100.00 monthly · next due Dec 15" */
export function planLine(plan: Pick<Plan, "installmentCents" | "frequency">, state: PlanState) {
  const per = plan.frequency === "monthly" ? "monthly" : plan.frequency === "weekly" ? "weekly" : "every 2 weeks";
  const next = state.nextDue ? ` · next ${formatDate(state.nextDue.dueOn)}` : "";
  return `${money(plan.installmentCents)} ${per}${next}`;
}

/** Plans for the Payment plans page: active (or ended), with names and where each stands. */
export async function listPlans(db: AnyDb, practiceId: number, today: string, ended: boolean) {
  const rows = await db
    .select({ plan: s.paymentPlans, first: s.patients.firstName, last: s.patients.lastName, chartNo: s.patients.chartNo })
    .from(s.paymentPlans)
    .innerJoin(s.patients, eq(s.patients.id, s.paymentPlans.guarantorId))
    .where(and(eq(s.paymentPlans.practiceId, practiceId), ended ? sql`${s.paymentPlans.status} <> 'active'` : eq(s.paymentPlans.status, "active")))
    .orderBy(ended ? desc(s.paymentPlans.endedAt) : asc(s.patients.lastName), asc(s.patients.firstName))
    .limit(ended ? 100 : 2000);
  const sums = await summarizePlans(db, rows.map((r) => r.plan), today);
  return rows.map((r) => ({ ...r, name: `${r.last}, ${r.first}`, summary: sums.get(r.plan.id)! }));
}
