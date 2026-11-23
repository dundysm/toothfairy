/*
 * Hygiene reappointment: of the hygiene visits in a period, how many patients
 * left with their next hygiene visit already booked. Pure.
 *
 * A hygiene visit is a day a patient had a hygiene recall procedure done
 * (cleaning, perio maintenance) or a finished visit in a hygiene chair / with
 * a hygienist / booked for a hygiene recall. "Booked before leaving" means a
 * later hygiene appointment existed by the end of the visit day; it still
 * counts if it was cancelled afterwards, because the patient did leave booked.
 */

import { daysBetween } from "./dates";

export type HygVisit = {
  patientId: number;
  date: string;
  providerId: number | null;
  appointmentId: number | null;
  inOffice: boolean; // today, still in the office (arrived / seated)
};

/** A later hygiene appointment, or a later hygiene visit that left no appointment behind (createdDay null). */
export type HygEvent = { appointmentId: number | null; date: string; startMin: number | null; status: string; createdDay: string | null };

export type ReappointOutcome = "reappointed" | "booked_later" | "not_booked";

export type ClassifiedVisit = HygVisit & {
  outcome: ReappointOutcome;
  daysToBook: number | null; // booked later: days after the visit
  next: { appointmentId: number | null; date: string; startMin: number | null; status: string } | null; // next live (or completed) hygiene visit
  lostBooking: "cancelled" | "broken" | null; // was booked, but that booking fell through and nothing replaced it
};

const LIVE = new Set(["scheduled", "confirmed", "arrived", "seated", "complete"]);

export const OUTCOME_LABEL: Record<ReappointOutcome, string> = {
  reappointed: "Booked before leaving",
  booked_later: "Booked later",
  not_booked: "Never booked",
};

/** Where the rate should be: most practice coaches aim for 90%+ of hygiene patients leaving booked. */
export const REAPPOINT_TARGET_PCT = 90;

export function classifyVisit(v: HygVisit, events: HygEvent[]): ClassifiedVisit {
  const after = events.filter((e) => e.date > v.date).sort((a, b) => a.date.localeCompare(b.date) || (a.startMin ?? 0) - (b.startMin ?? 0));
  const booked = after.filter((e) => e.createdDay != null);
  const atVisit = booked.some((e) => e.createdDay! <= v.date);
  const firstLater = booked.filter((e) => e.createdDay! > v.date).sort((a, b) => a.createdDay!.localeCompare(b.createdDay!))[0];
  const next = after.find((e) => LIVE.has(e.status)) ?? null;
  const outcome: ReappointOutcome = atVisit ? "reappointed" : firstLater ? "booked_later" : "not_booked";
  const fell = !next && booked.length ? booked[booked.length - 1].status : null;
  return {
    ...v,
    outcome,
    daysToBook: !atVisit && firstLater ? daysBetween(v.date, firstLater.createdDay!) : null,
    next: next && { appointmentId: next.appointmentId, date: next.date, startMin: next.startMin, status: next.status },
    lostBooking: fell === "cancelled" || fell === "broken" ? fell : null,
  };
}

export type ReappointStats = { visits: number; reappointed: number; bookedLater: number; notBooked: number; ratePct: number | null; bookedNowPct: number | null; unbookedNow: number };

export function reappointStats(visits: ClassifiedVisit[]): ReappointStats {
  const n = visits.length;
  const reappointed = visits.filter((v) => v.outcome === "reappointed").length;
  const bookedLater = visits.filter((v) => v.outcome === "booked_later").length;
  const withNext = visits.filter((v) => v.next).length;
  return {
    visits: n,
    reappointed,
    bookedLater,
    notBooked: n - reappointed - bookedLater,
    ratePct: n ? Math.round((reappointed / n) * 100) : null,
    bookedNowPct: n ? Math.round((withNext / n) * 100) : null,
    unbookedNow: n - withNext,
  };
}

/** Stats per key (provider, month), in first-seen order of the sorted keys. */
export function groupStats<K extends string | number>(visits: ClassifiedVisit[], keyOf: (v: ClassifiedVisit) => K): { key: K; stats: ReappointStats }[] {
  const by = new Map<K, ClassifiedVisit[]>();
  for (const v of visits) by.set(keyOf(v), [...(by.get(keyOf(v)) ?? []), v]);
  return [...by.entries()].map(([key, vs]) => ({ key, stats: reappointStats(vs) }));
}

/**
 * Who to call: each patient's latest visit in the period that has no next
 * hygiene visit on the books now. Oldest visit first (longest without one).
 */
export function toCall(visits: ClassifiedVisit[]): ClassifiedVisit[] {
  const latest = new Map<number, ClassifiedVisit>();
  for (const v of visits) {
    const cur = latest.get(v.patientId);
    if (!cur || v.date > cur.date) latest.set(v.patientId, v);
  }
  return [...latest.values()].filter((v) => !v.next).sort((a, b) => a.date.localeCompare(b.date) || a.patientId - b.patientId);
}
