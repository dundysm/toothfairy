import { addDays } from "./dates";
import { money, parseMoney } from "./money";

/*
 * Payment plan math. Pure, so it is unit-tested and the same numbers show up
 * on the agreement, the ledger, statements and the Pay box.
 *
 * - The schedule (amortize) is what the patient agrees to: equal installments,
 *   each paying that period's interest first, the last one paying the rest.
 * - What actually happens can differ (paying early, late, or less), so the
 *   interest posted for each period is worked out from what was really paid
 *   by its due date (planChargesDue), and so is "past due" (planState).
 * - Payments go to interest and late fees first, then principal.
 */

export type Frequency = "monthly" | "biweekly" | "weekly";
export const FREQUENCIES: Frequency[] = ["monthly", "biweekly", "weekly"];
export const FREQUENCY_LABEL: Record<Frequency, string> = { monthly: "Monthly", biweekly: "Every 2 weeks", weekly: "Weekly" };
export const PER: Record<Frequency, string> = { monthly: "a month", biweekly: "every 2 weeks", weekly: "a week" };
const PERIODS_PER_YEAR: Record<Frequency, number> = { monthly: 12, biweekly: 26, weekly: 52 };
/** Late-fee grace must end before the next installment is due. */
export const MAX_GRACE_DAYS: Record<Frequency, number> = { monthly: 27, biweekly: 13, weekly: 6 };
export const MAX_APR_BPS = 3600;
export const MAX_INSTALLMENTS = 120;

export class PlanError extends Error {}

export type PlanTerms = {
  principalCents: number;
  aprBps: number;
  installmentCents: number;
  installments: number;
  frequency: Frequency;
  firstDueOn: string;
  graceDays: number;
  lateFeeCents: number;
};

export type ScheduleRow = { n: number; dueOn: string; paymentCents: number; interestCents: number; principalCents: number; balanceAfterCents: number };

export function periodRate(aprBps: number, f: Frequency) {
  return aprBps / 10000 / PERIODS_PER_YEAR[f];
}

/** "1,250" bps -> "12.50%" */
export function aprLabel(bps: number) {
  return `${(bps / 100).toFixed(2)}%`;
}

function addMonths(iso: string, months: number, day: number) {
  const [y, m] = iso.split("-").map(Number);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = total % 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return `${ny}-${String(nm + 1).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`;
}

/** Due date of installment k (0-based). Monthly plans keep the day of the month (the 31st becomes the 30th, or the 28th in February). */
export function dueDate(firstDueOn: string, f: Frequency, k: number) {
  if (f === "monthly") return addMonths(firstDueOn, k, Number(firstDueOn.slice(8, 10)));
  return addDays(firstDueOn, k * (f === "weekly" ? 7 : 14));
}

/** The installment that pays off `principal` in n payments. */
export function installmentFor(principalCents: number, aprBps: number, n: number, f: Frequency) {
  if (!Number.isInteger(n) || n < 1 || n > MAX_INSTALLMENTS) throw new PlanError(`Pick between 1 and ${MAX_INSTALLMENTS} payments`);
  const r = periodRate(aprBps, f);
  if (r === 0) return Math.ceil(principalCents / n);
  return Math.ceil((principalCents * r) / (1 - Math.pow(1 + r, -n)));
}

/** How many payments of `installment` it takes. */
export function countFor(principalCents: number, aprBps: number, installmentCents: number, f: Frequency) {
  if (!Number.isInteger(installmentCents) || installmentCents <= 0) throw new PlanError("Enter a payment amount");
  const r = periodRate(aprBps, f);
  let n: number;
  if (r === 0) n = Math.ceil(principalCents / installmentCents);
  else {
    const interest = principalCents * r;
    if (installmentCents <= interest) throw new PlanError(`${money(installmentCents)} doesn't cover the interest (${money(Math.ceil(interest))} ${PER[f]})`);
    n = Math.ceil(-Math.log(1 - interest / installmentCents) / Math.log(1 + r) - 1e-9);
  }
  if (n > MAX_INSTALLMENTS) throw new PlanError(`That would take ${n} payments; the most is ${MAX_INSTALLMENTS}`);
  return Math.max(1, n);
}

/** The agreed schedule, assuming every payment is made on time. */
export function amortize(t: Pick<PlanTerms, "principalCents" | "aprBps" | "installmentCents" | "installments" | "frequency" | "firstDueOn">): ScheduleRow[] {
  const r = periodRate(t.aprBps, t.frequency);
  let bal = t.principalCents;
  const rows: ScheduleRow[] = [];
  for (let k = 0; k < t.installments && bal > 0; k++) {
    const interest = Math.round(bal * r);
    const last = k === t.installments - 1 || bal + interest <= t.installmentCents;
    const pay = last ? bal + interest : t.installmentCents;
    const principal = pay - interest;
    bal -= principal;
    rows.push({ n: k + 1, dueOn: dueDate(t.firstDueOn, t.frequency, k), paymentCents: pay, interestCents: interest, principalCents: principal, balanceAfterCents: bal });
  }
  return rows;
}

/** The Truth in Lending numbers for the agreement. */
export function disclosure(principalCents: number, aprBps: number, rows: ScheduleRow[]) {
  const financeChargeCents = rows.reduce((a, r) => a + r.interestCents, 0);
  return { amountFinancedCents: principalCents, financeChargeCents, totalOfPaymentsCents: principalCents + financeChargeCents, aprBps };
}

/** Check terms someone typed in; returns the schedule. */
export function checkTerms(t: PlanTerms, balanceCents: number): ScheduleRow[] {
  if (!Number.isInteger(t.principalCents) || t.principalCents < 100) throw new PlanError("The plan must be for at least $1.00");
  if (t.principalCents > balanceCents) throw new PlanError(`The plan can't be for more than the account owes (${money(Math.max(0, balanceCents))})`);
  if (!Number.isInteger(t.aprBps) || t.aprBps < 0 || t.aprBps > MAX_APR_BPS) throw new PlanError(`Interest must be between 0% and ${aprLabel(MAX_APR_BPS)} a year`);
  if (!Number.isInteger(t.lateFeeCents) || t.lateFeeCents < 0 || t.lateFeeCents > 10000) throw new PlanError("Late fee must be between $0 and $100");
  if (!Number.isInteger(t.graceDays) || t.graceDays < 0 || t.graceDays > MAX_GRACE_DAYS[t.frequency]) throw new PlanError(`Grace period must be 0–${MAX_GRACE_DAYS[t.frequency]} days for ${FREQUENCY_LABEL[t.frequency].toLowerCase()} payments`);
  if (t.installments < 1 || t.installments > MAX_INSTALLMENTS) throw new PlanError(`Pick between 1 and ${MAX_INSTALLMENTS} payments`);
  const rows = amortize(t);
  const last = rows.at(-1);
  if (!last || last.balanceAfterCents !== 0) throw new PlanError("Those payments don't pay off the plan");
  if (last.paymentCents > t.installmentCents * 2 && rows.length > 1) throw new PlanError("The last payment would be more than twice the others — add a payment or raise the amount");
  return rows;
}

export type PlanTotals = {
  /** payments toward the plan, with the day each was received */
  payments: { on: string; cents: number }[];
  interestCents: number;
  feesCents: number;
};

export type PlanState = {
  balanceCents: number;
  paidCents: number;
  pastDueCents: number;
  nextDue: { dueOn: string; cents: number } | null;
  finalDueOn: string;
  /** installments fully covered by what's been paid */
  covered: number;
  /** behind by more than the grace period */
  late: boolean;
  paidOff: boolean;
};

export function planState(t: PlanTerms, rows: ScheduleRow[], totals: PlanTotals, today: string): PlanState {
  const paid = totals.payments.reduce((a, p) => a + p.cents, 0);
  const balance = t.principalCents + totals.interestCents + totals.feesCents - paid;
  const finalDueOn = rows.at(-1)?.dueOn ?? t.firstDueOn;
  let dueToDate = rows.filter((r) => r.dueOn <= today).reduce((a, r) => a + r.paymentCents, 0) + totals.feesCents; // late fees are due right away
  if (today >= finalDueOn) dueToDate = paid + Math.max(0, balance); // after the last date, everything left is due
  const pastDue = Math.max(0, Math.min(Math.max(0, balance), dueToDate - paid));
  const next = rows.find((r) => r.dueOn > today);
  const nextCents = next ? Math.min(next.paymentCents, Math.max(0, balance - pastDue)) : 0;
  let covered = 0;
  let cum = 0;
  for (const r of rows) {
    cum += r.paymentCents;
    if (paid < cum) break;
    covered++;
  }
  const oldest = rows[covered];
  return {
    balanceCents: balance,
    paidCents: paid,
    pastDueCents: pastDue,
    nextDue: next && nextCents > 0 ? { dueOn: next.dueOn, cents: nextCents } : null,
    finalDueOn,
    covered,
    late: pastDue > 0 && (!oldest || addDays(oldest.dueOn, t.graceDays) < today),
    paidOff: balance <= 0,
  };
}

/** A statement asks for plan installments due by its pay-by date, or within the next month if that's later (the next statement comes in about a month). */
export function statementWindow(today: string, payBy: string) {
  const month = addDays(today, 31);
  return payBy > month ? payBy : month;
}

/** What the plan asks for by a date: anything past due plus installments due by then (a statement's due date). */
export function planDueBy(state: PlanState, rows: ScheduleRow[], today: string, by: string) {
  const upcoming = rows.filter((r) => r.dueOn > today && r.dueOn <= by).reduce((a, r) => a + r.paymentCents, 0);
  return Math.max(0, Math.min(Math.max(0, state.balanceCents), state.pastDueCents + upcoming));
}

export type PlanCharge = { key: string; kind: "interest" | "late"; n: number; cents: number; chargeOn: string };

/**
 * Interest and late fees due by today that haven't been posted yet.
 * `posted` maps charge keys already on the ledger to what they came to (0 if
 * reversed), so running this again posts nothing new.
 *
 * - Interest for each period is charged on its due date, on the principal
 *   still owed going into that day (payments cover interest and fees first),
 *   so a patient who pays on time is charged exactly the agreed schedule.
 *   It keeps going after the last scheduled date while principal is owed.
 * - A late fee is charged the day after the grace period when payments by
 *   then don't cover the installments due so far.
 */
export function planChargesDue(planId: number, t: PlanTerms, rows: ScheduleRow[], payments: { on: string; cents: number }[], posted: Map<string, number>, today: string): PlanCharge[] {
  const r = periodRate(t.aprBps, t.frequency);
  const charges: { on: string; cents: number }[] = [];
  const out: PlanCharge[] = [];
  const paidBy = (d: string) => payments.filter((p) => p.on <= d).reduce((a, p) => a + p.cents, 0);
  const chargedBy = (d: string) => charges.filter((c) => c.on <= d).reduce((a, c) => a + c.cents, 0);
  const add = (key: string, kind: PlanCharge["kind"], n: number, on: string, compute: () => number) => {
    const known = posted.get(key);
    const cents = known ?? compute();
    if (cents > 0) charges.push({ on, cents });
    if (known == null && cents > 0) out.push({ key, kind, n, cents, chargeOn: on });
  };
  for (let k = 0; k < MAX_INSTALLMENTS * 5; k++) {
    const dueOn = dueDate(t.firstDueOn, t.frequency, k);
    if (dueOn > today) break;
    // the period's interest is on what was owed going into its due date (a payment made on the due date pays it)
    const prior = addDays(dueOn, -1);
    const principalLeft = () => t.principalCents - Math.max(0, paidBy(prior) - chargedBy(prior));
    if (k >= rows.length && principalLeft() <= 0) break;
    if (r > 0) add(`plan:${planId}:interest:${k + 1}`, "interest", k + 1, dueOn, () => Math.round(Math.max(0, principalLeft()) * r));
    if (t.lateFeeCents > 0 && k < rows.length) {
      const lastGraceDay = addDays(dueOn, t.graceDays);
      const chargeOn = addDays(lastGraceDay, 1);
      if (chargeOn <= today) {
        add(`plan:${planId}:late:${k + 1}`, "late", k + 1, chargeOn, () => {
          const required = rows.slice(0, k + 1).reduce((a, x) => a + x.paymentCents, 0);
          const owed = t.principalCents + chargedBy(lastGraceDay);
          return Math.min(required, owed) - paidBy(lastGraceDay) > 0 ? t.lateFeeCents : 0;
        });
      }
    } else if (r === 0 && k >= rows.length) break;
  }
  return out;
}

/**
 * How much of a payment counts toward the plan: what the plan has due now
 * first, then the rest of the account's balance, then paying the plan ahead.
 */
export function splitTowardPlan(amountCents: number, p: { planDueNowCents: number; planBalanceCents: number; otherBalanceCents: number }) {
  const due = Math.max(0, Math.min(amountCents, p.planDueNowCents, p.planBalanceCents));
  let rest = amountCents - due;
  rest -= Math.min(rest, Math.max(0, p.otherBalanceCents));
  return due + Math.max(0, Math.min(rest, p.planBalanceCents - due));
}

/** The setup form as typed (shared by the dialog's live preview and the server). */
export type PlanForm = { principal: string; apr: string; by: "count" | "amount"; count: string; amount: string; frequency: Frequency; firstDueOn: string; lateFee: string; graceDays: string };

export function termsFromForm(f: PlanForm): PlanTerms {
  const principalCents = parseMoney(f.principal);
  if (!principalCents) throw new PlanError("Enter the amount going on the plan");
  const aprText = f.apr.trim() || "0";
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(aprText)) throw new PlanError("Interest: enter a yearly rate like 0, 9.9 or 12");
  const aprBps = Math.round(Number(aprText) * 100);
  if (!FREQUENCIES.includes(f.frequency)) throw new PlanError("Pick how often payments are due");
  let installments: number;
  let installmentCents: number;
  if (f.by === "count") {
    installments = Number(f.count);
    installmentCents = installmentFor(principalCents, aprBps, installments, f.frequency);
  } else {
    const a = parseMoney(f.amount);
    if (!a) throw new PlanError("Enter the payment amount");
    installmentCents = a;
    installments = countFor(principalCents, aprBps, a, f.frequency);
  }
  const lateFeeCents = f.lateFee.trim() ? parseMoney(f.lateFee) : 0;
  if (lateFeeCents == null) throw new PlanError("Late fee: enter an amount like 25, or leave it blank");
  const graceDays = Number(f.graceDays || 0);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.firstDueOn)) throw new PlanError("Pick the first due date");
  return { principalCents, aprBps, installmentCents, installments, frequency: f.frequency, firstDueOn: f.firstDueOn, graceDays, lateFeeCents };
}
