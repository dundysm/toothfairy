import { owedLongerThan } from "./aging";
import { money } from "./money";

/*
 * Monthly finance charges: interest on the part of a balance that is older
 * than the practice's cut-off, at a monthly rate of APR / 12. Insurance we
 * still expect is not charged. Pure, so a preview and the posted run agree.
 */

export type FinanceSettings = { aprBps: number; afterDays: number; minBalanceCents: number; minChargeCents: number };

export type FinanceResult = { balanceCents: number; pastDueCents: number; chargeCents: number; skip: string | null };

export function financeCharge(entries: { amountCents: number; postedOn: string }[], pendingInsuranceCents: number, today: string, f: FinanceSettings): FinanceResult {
  const balance = entries.reduce((a, e) => a + e.amountCents, 0);
  const older = owedLongerThan(entries, today, f.afterDays);
  const pastDue = Math.max(0, Math.min(older, balance - Math.max(0, pendingInsuranceCents)));
  const base = { balanceCents: balance, pastDueCents: pastDue, chargeCents: 0 };
  if (balance < f.minBalanceCents) return { ...base, skip: balance <= 0 ? "Nothing owed" : `Owes less than ${money(f.minBalanceCents)}` };
  if (pastDue <= 0) return { ...base, skip: `Nothing older than ${f.afterDays} days` };
  let charge = Math.round((pastDue * f.aprBps) / 10000 / 12);
  if (charge > 0 && f.minChargeCents > 0 && charge < f.minChargeCents) charge = f.minChargeCents;
  if (charge <= 0) return { ...base, skip: "Charge rounds to $0.00" };
  return { ...base, chargeCents: charge, skip: null };
}

/** "Finance charge — 1.50% of $240.00 past due" */
export function financeDescription(aprBps: number, pastDueCents: number) {
  return `Finance charge — ${(aprBps / 1200).toFixed(2)}% of ${money(pastDueCents)} past due`;
}

/** Calendar month of a date: "2026-11". */
export const periodOf = (iso: string) => iso.slice(0, 7);
