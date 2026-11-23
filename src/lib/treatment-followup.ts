/*
 * Treatment follow-up: who to call about planned treatment first, and how
 * much insurance would still pay for it this year. Pure.
 */

import { daysBetween } from "./dates";

export type FollowupBenefits = {
  label: string; // "Delta Dental PPO"
  remainingCents: number | null; // primary annual max left this year; null = no maximum
  deductibleLeftCents: number; // primary deductible still to meet
  insuranceCents: number; // estimated insurance share of the unbooked treatment
  patientCents: number; // estimated patient share
  writeoffCents: number; // PPO discount off the office fee
};

export type FollowupSort = "amount" | "benefits" | "oldest" | "patient";

export const SORT_LABEL: Record<FollowupSort, string> = {
  amount: "Biggest treatment first",
  benefits: "Most insurance left first",
  oldest: "Waiting longest first",
  patient: "Smallest patient share first",
};

type Sortable = { totalCents: number; oldest: string; name: string; benefits: FollowupBenefits | null };

/** Benefits still on the table this year: what insurance would pay toward the treatment (capped by what's left). */
export const usableCents = (b: FollowupBenefits | null) => b?.insuranceCents ?? 0;

export function sortFollowup<T extends Sortable>(rows: T[], by: FollowupSort): T[] {
  const r = [...rows];
  const tie = (a: T, b: T) => a.name.localeCompare(b.name);
  switch (by) {
    case "benefits":
      return r.sort((a, b) => usableCents(b.benefits) - usableCents(a.benefits) || b.totalCents - a.totalCents || tie(a, b));
    case "oldest":
      return r.sort((a, b) => a.oldest.localeCompare(b.oldest) || tie(a, b));
    case "patient":
      return r.sort((a, b) => (a.benefits?.patientCents ?? a.totalCents) - (b.benefits?.patientCents ?? b.totalCents) || tie(a, b));
    default:
      return r.sort((a, b) => b.totalCents - a.totalCents || tie(a, b));
  }
}

/** Patients whose insurance would still pay something toward the treatment this year. */
export const hasUsableBenefits = (r: { benefits: FollowupBenefits | null }) => usableCents(r.benefits) > 0;

/**
 * Days until benefits renew (calendar benefit years, as stored on plans), and
 * whether it's the time of year to push unused benefits (the last 60 days).
 */
export function benefitYear(today: string) {
  const year = Number(today.slice(0, 4));
  const renews = `${year + 1}-01-01`;
  const days = daysBetween(today, renews);
  return { renews, days, yearEnd: days <= 60 };
}

export type AcceptanceStats = { presented: number; presentedCents: number; accepted: number; acceptedCents: number; rejected: number; rejectedCents: number; open: number; openCents: number };

/** Case acceptance from plans presented in a period: by count and by dollars. */
export function acceptance(plans: { status: string; totalCents: number }[]): AcceptanceStats & { ratePct: number | null; dollarRatePct: number | null } {
  const s: AcceptanceStats = { presented: 0, presentedCents: 0, accepted: 0, acceptedCents: 0, rejected: 0, rejectedCents: 0, open: 0, openCents: 0 };
  for (const p of plans) {
    s.presented++;
    s.presentedCents += p.totalCents;
    if (p.status === "accepted" || p.status === "completed") {
      s.accepted++;
      s.acceptedCents += p.totalCents;
    } else if (p.status === "rejected") {
      s.rejected++;
      s.rejectedCents += p.totalCents;
    } else {
      s.open++;
      s.openCents += p.totalCents;
    }
  }
  return {
    ...s,
    ratePct: s.presented ? Math.round((s.accepted / s.presented) * 100) : null,
    dollarRatePct: s.presentedCents ? Math.round((s.acceptedCents / s.presentedCents) * 100) : null,
  };
}
