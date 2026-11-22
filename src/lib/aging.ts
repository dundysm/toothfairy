import { daysBetween } from "./dates";

export type AgingBuckets = {
  current: number; // 0-30
  d31_60: number;
  d61_90: number;
  over90: number;
  credit: number; // unapplied credit (negative balance), as a positive number
  balance: number;
};

/**
 * Age an account FIFO: credits (payments, negative adjustments) pay off the
 * oldest debits first; whatever debit remains is bucketed by its age.
 * Amounts are signed cents (debits +, credits -).
 */
export function ageAccount(entries: { amountCents: number; postedOn: string }[], today: string): AgingBuckets {
  const debits = entries
    .filter((e) => e.amountCents > 0)
    .map((e) => ({ ...e, open: e.amountCents }))
    .sort((a, b) => a.postedOn.localeCompare(b.postedOn));
  let credit = -entries.filter((e) => e.amountCents < 0).reduce((a, e) => a + e.amountCents, 0);

  for (const d of debits) {
    if (credit <= 0) break;
    const applied = Math.min(credit, d.open);
    d.open -= applied;
    credit -= applied;
  }

  const out: AgingBuckets = { current: 0, d31_60: 0, d61_90: 0, over90: 0, credit, balance: 0 };
  for (const d of debits) {
    if (!d.open) continue;
    const age = daysBetween(d.postedOn, today);
    if (age <= 30) out.current += d.open;
    else if (age <= 60) out.d31_60 += d.open;
    else if (age <= 90) out.d61_90 += d.open;
    else out.over90 += d.open;
  }
  out.balance = out.current + out.d31_60 + out.d61_90 + out.over90 - out.credit;
  return out;
}
