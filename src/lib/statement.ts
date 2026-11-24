import { ageAccount } from "./aging";
import { addDays } from "./dates";

/*
 * Patient statement math. Pure, so it can be unit-tested and so a stored
 * statement can be explained line by line.
 *
 *   previous balance  = everything posted on or before periodStart
 *   activity          = everything posted after periodStart, up to the statement date
 *   balance           = previous + activity
 *   amount due        = balance − insurance we still expect to receive (never below 0)
 *                       on a payment plan: what the plan asks for by the due date, plus
 *                       whatever is owed outside the plan (less insurance)
 */

export type StatementEntry = { postedOn: string; patient: string; description: string; amountCents: number; id?: number; reversesId?: number | null };

export type StatementCalc = {
  periodStart: string;
  previousBalanceCents: number;
  lines: StatementEntry[];
  balanceCents: number;
  pendingInsuranceCents: number;
  amountDueCents: number;
  aging: { current: number; d31_60: number; d61_90: number; over90: number };
};

/** With no earlier statement, show the last 60 days of activity. */
export const FIRST_STATEMENT_LOOKBACK_DAYS = 60;

export function buildStatement(input: {
  entries: StatementEntry[];
  statementDate: string;
  lastStatementDate: string | null;
  pendingInsuranceCents: number;
  /** the account's payment plan: what it asks for by the due date, and what is left on it */
  plan?: { dueNowCents: number; balanceCents: number } | null;
}): StatementCalc {
  const { statementDate } = input;
  const periodStart = input.lastStatementDate ?? addDays(statementDate, -FIRST_STATEMENT_LOOKBACK_DAYS);
  const upTo = input.entries.filter((e) => e.postedOn <= statementDate);
  const previousBalanceCents = upTo.filter((e) => e.postedOn <= periodStart).reduce((s, e) => s + e.amountCents, 0);
  const inPeriod = upTo.filter((e) => e.postedOn > periodStart);
  const balanceCents = previousBalanceCents + inPeriod.reduce((s, e) => s + e.amountCents, 0);
  // a mistake and its reversal inside the same period net to zero: leave both off the statement
  const ids = new Set(inPeriod.map((e) => e.id).filter((x) => x != null));
  const cancelled = new Set(inPeriod.filter((e) => e.reversesId != null && ids.has(e.reversesId)).flatMap((e) => [e.id, e.reversesId]));
  const lines = inPeriod
    .filter((e) => e.id == null || !cancelled.has(e.id))
    .sort((a, b) => a.postedOn.localeCompare(b.postedOn))
    .map(({ postedOn, patient, description, amountCents }) => ({ postedOn, patient, description, amountCents }));
  const pending = Math.max(0, input.pendingInsuranceCents);
  const a = ageAccount(upTo, statementDate);
  return {
    periodStart,
    previousBalanceCents,
    lines,
    balanceCents,
    pendingInsuranceCents: pending,
    amountDueCents: input.plan
      ? Math.max(0, Math.min(balanceCents, input.plan.dueNowCents + Math.max(0, balanceCents - Math.max(0, input.plan.balanceCents) - pending)))
      : Math.max(0, balanceCents - pending),
    aging: { current: a.current, d31_60: a.d31_60, d61_90: a.d61_90, over90: a.over90 },
  };
}
