/*
 * Office hours and open-slot finding for online booking. Pure: callers pass
 * the existing appointments and "now".
 */

import { addDays } from "./dates";

export type Interval = { start: number; end: number }; // minutes from midnight
export type WeekHours = Record<string, Interval[]>; // "0" Sunday … "6" Saturday

/** Mon–Fri 8–12 and 1–5. */
export const DEFAULT_HOURS: WeekHours = {
  "0": [],
  "1": [{ start: 480, end: 720 }, { start: 780, end: 1020 }],
  "2": [{ start: 480, end: 720 }, { start: 780, end: 1020 }],
  "3": [{ start: 480, end: 720 }, { start: 780, end: 1020 }],
  "4": [{ start: 480, end: 720 }, { start: 780, end: 1020 }],
  "5": [{ start: 480, end: 720 }, { start: 780, end: 1020 }],
  "6": [],
};

export const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function dayOfWeek(iso: string) {
  return new Date(iso + "T12:00:00Z").getUTCDay();
}

/** Sorted, non-overlapping, within the day, at least 15 minutes long. */
export function cleanHours(h: WeekHours): WeekHours {
  const out: WeekHours = {};
  for (let d = 0; d < 7; d++) {
    const list = (h[String(d)] ?? [])
      .map((i) => ({ start: Math.max(0, Math.round(i.start)), end: Math.min(24 * 60, Math.round(i.end)) }))
      .filter((i) => i.end - i.start >= 15)
      .sort((a, b) => a.start - b.start);
    const merged: Interval[] = [];
    for (const i of list) {
      const last = merged[merged.length - 1];
      if (last && i.start <= last.end) last.end = Math.max(last.end, i.end);
      else merged.push({ ...i });
    }
    out[String(d)] = merged;
  }
  return out;
}

export type Busy = { operatoryId: number; providerId: number; date: string; startMin: number; durationMin: number };
export type Slot = { startMin: number; operatoryId: number; providerId: number };
export type DaySlots = { date: string; slots: Slot[] };

const overlaps = (a0: number, a1: number, b0: number, b1: number) => a0 < b1 && b0 < a1;

/**
 * Open times for a visit of `durationMin`: inside office hours, not on a
 * closed date, not before `earliest`, with a free chair from `operatoryIds`
 * and a free provider from `providerIds` (a provider can't be in two chairs).
 */
export function findSlots(opts: {
  fromDate: string;
  days: number;
  hours: WeekHours;
  closedDates: string[];
  step: number;
  durationMin: number;
  operatoryIds: number[];
  providerIds: number[];
  busy: Busy[];
  earliest: { date: string; minutes: number };
}): DaySlots[] {
  const out: DaySlots[] = [];
  if (!opts.operatoryIds.length || !opts.providerIds.length || opts.durationMin <= 0) return out;
  const closed = new Set(opts.closedDates);
  const byDate = new Map<string, Busy[]>();
  for (const b of opts.busy) byDate.set(b.date, [...(byDate.get(b.date) ?? []), b]);
  for (let i = 0; i < opts.days; i++) {
    const date = addDays(opts.fromDate, i);
    if (closed.has(date) || date < opts.earliest.date) continue;
    const intervals = opts.hours[String(dayOfWeek(date))] ?? [];
    const busy = byDate.get(date) ?? [];
    const slots: Slot[] = [];
    for (const iv of intervals) {
      let t = Math.ceil(iv.start / opts.step) * opts.step;
      for (; t + opts.durationMin <= iv.end; t += opts.step) {
        if (date === opts.earliest.date && t < opts.earliest.minutes) continue;
        const end = t + opts.durationMin;
        const clash = busy.filter((b) => overlaps(t, end, b.startMin, b.startMin + b.durationMin));
        const op = opts.operatoryIds.find((o) => !clash.some((b) => b.operatoryId === o));
        const prov = opts.providerIds.find((p) => !clash.some((b) => b.providerId === p));
        if (op != null && prov != null) slots.push({ startMin: t, operatoryId: op, providerId: prov });
      }
    }
    if (slots.length) out.push({ date, slots });
  }
  return out;
}

/** Is this exact slot still open? (Re-checked at submit time, in case someone else just took it.) */
export function slotIsOpen(s: { date: string; startMin: number; durationMin: number; operatoryId: number; providerId: number }, busy: Busy[]) {
  return !busy.some((b) => b.date === s.date && overlaps(s.startMin, s.startMin + s.durationMin, b.startMin, b.startMin + b.durationMin) && (b.operatoryId === s.operatoryId || b.providerId === s.providerId));
}

// ---------------------------------------------------------------- matching the person to a chart

export type Candidate = { id: number; firstName: string; lastName: string; preferredName: string | null; birthDate: string | null; phone: string | null; email: string | null };

const nm = (s: string | null | undefined) => (s ?? "").toLowerCase().normalize("NFD").replace(/[^a-z]/g, "");
const digits = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "").slice(-10);

/**
 * Find the patient an online booking belongs to: same last name and birth
 * date, and first or preferred name. Ties are broken by phone or email. Never
 * guesses between two people.
 */
export function matchPatient(cands: Candidate[], p: { firstName: string; lastName: string; birthDate: string; phone: string | null; email: string | null }): { kind: "one"; id: number } | { kind: "none" } | { kind: "many"; ids: number[] } {
  const first = nm(p.firstName);
  const hits = cands.filter((c) => c.birthDate === p.birthDate && nm(c.lastName) === nm(p.lastName) && (nm(c.firstName) === first || nm(c.preferredName) === first));
  if (hits.length === 1) return { kind: "one", id: hits[0].id };
  if (!hits.length) return { kind: "none" };
  const narrowed = hits.filter((c) => (p.phone && digits(c.phone) && digits(c.phone) === digits(p.phone)) || (p.email && c.email && c.email.toLowerCase() === p.email.toLowerCase()));
  if (narrowed.length === 1) return { kind: "one", id: narrowed[0].id };
  return { kind: "many", ids: hits.map((h) => h.id) };
}
