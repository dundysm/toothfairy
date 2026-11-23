/*
 * "Find a time": the next open times for a visit, the way front-desk staff
 * search (Dentrix's Find New Appointment Time). Pure: callers pass office
 * hours, provider availability and what's already booked.
 *
 * Results are openings, not every 10-minute step: each is a stretch where a
 * chair and a provider are both free, with the first time the visit could
 * start and how long the stretch lasts.
 */

import { addDays } from "./dates";
import { dayOfWeek, providerAvailable, type Busy, type ProviderAvail, type WeekHours } from "./availability";

export type FindQuery = {
  fromDate: string;
  horizonDays: number; // how far ahead to look
  durationMin: number;
  providerIds: number[]; // candidates, preferred first
  operatoryIds: number[]; // candidates, preferred first
  weekdays?: number[]; // 0 = Sunday; empty = any
  fromMin?: number | null; // the visit must start at or after
  toMin?: number | null; // and end by
  startByMin?: number | null; // and start by
  earliest: { date: string; minutes: number }; // not before now
  maxPerDay?: number;
  maxDays?: number;
};

export type Opening = {
  date: string;
  startMin: number; // first possible start
  latestStart: number; // last start that still fits
  freeUntil: number; // end of the free stretch
  operatoryId: number;
  providerId: number;
};

const overlaps = (a0: number, a1: number, b0: number, b1: number) => a0 < b1 && b0 < a1;

export function findOpenings(
  q: FindQuery,
  env: { hours: WeekHours; closedDates: string[]; step: number; busy: Busy[]; providers: Record<number, ProviderAvail>; patientBusy?: { date: string; startMin: number; durationMin: number }[] },
): Opening[] {
  const out: Opening[] = [];
  if (!q.providerIds.length || !q.operatoryIds.length || q.durationMin <= 0) return out;
  const maxPerDay = q.maxPerDay ?? 4;
  const maxDays = q.maxDays ?? 10;
  const closed = new Set(env.closedDates);
  const byDate = new Map<string, Busy[]>();
  for (const b of env.busy) byDate.set(b.date, [...(byDate.get(b.date) ?? []), b]);
  let days = 0;

  for (let i = 0; i < q.horizonDays && days < maxDays; i++) {
    const date = addDays(q.fromDate, i);
    if (date < q.earliest.date || closed.has(date)) continue;
    const dow = dayOfWeek(date);
    if (q.weekdays?.length && !q.weekdays.includes(dow)) continue;
    const office = env.hours[String(dow)] ?? [];
    if (!office.length) continue;
    const busy = byDate.get(date) ?? [];
    const mine = (env.patientBusy ?? []).filter((b) => b.date === date); // the patient can't be in two places
    const found: Opening[] = [];

    for (const providerId of q.providerIds) {
      const avail = env.providers[providerId];
      const provBusy = busy.filter((b) => b.providerId === providerId);
      // the provider's usual chair first
      const ops = avail?.defaultOperatoryId != null && q.operatoryIds.includes(avail.defaultOperatoryId) ? [avail.defaultOperatoryId, ...q.operatoryIds.filter((o) => o !== avail.defaultOperatoryId)] : q.operatoryIds;
      for (const operatoryId of ops) {
        const chairBusy = busy.filter((b) => b.operatoryId === operatoryId);
        let run: { start: number; last: number } | null = null;
        const flush = () => {
          if (run) found.push({ date, startMin: run.start, latestStart: run.last, freeUntil: run.last + q.durationMin, operatoryId, providerId });
          run = null;
        };
        for (const iv of office) {
          for (let t = Math.ceil(iv.start / env.step) * env.step; t + q.durationMin <= iv.end; t += env.step) {
            const end = t + q.durationMin;
            const ok =
              !(date === q.earliest.date && t < q.earliest.minutes) &&
              (q.fromMin == null || t >= q.fromMin) &&
              (q.toMin == null || end <= q.toMin) &&
              (q.startByMin == null || t <= q.startByMin) &&
              !chairBusy.some((b) => overlaps(t, end, b.startMin, b.startMin + b.durationMin)) &&
              !provBusy.some((b) => overlaps(t, end, b.startMin, b.startMin + b.durationMin)) &&
              !mine.some((b) => overlaps(t, end, b.startMin, b.startMin + b.durationMin)) &&
              (!avail || providerAvailable(avail, date, t, end).ok);
            if (ok && run && t === run.last + env.step) run.last = t;
            else {
              flush();
              if (ok) run = { start: t, last: t };
            }
          }
          flush(); // office blocks (lunch) end a stretch
        }
      }
    }

    // one opening per provider and start time (their usual chair wins), earliest first
    const seen = new Set<string>();
    const day = found
      .sort((a, b) => a.startMin - b.startMin || q.providerIds.indexOf(a.providerId) - q.providerIds.indexOf(b.providerId))
      .filter((o) => {
        const k = `${o.providerId}:${o.startMin}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .slice(0, maxPerDay);
    if (day.length) {
      out.push(...day);
      days++;
    }
  }
  return out;
}

/** "Morning", "Afternoon" and so on as minute windows for the search form. */
export const TIME_WINDOWS: Record<string, { label: string; fromMin: number | null; toMin: number | null; startByMin: number | null }> = {
  any: { label: "Any time", fromMin: null, toMin: null, startByMin: null },
  morning: { label: "Morning (done by noon)", fromMin: null, toMin: 12 * 60, startByMin: null },
  afternoon: { label: "Afternoon (from noon)", fromMin: 12 * 60, toMin: null, startByMin: null },
  early: { label: "First thing (start by 9)", fromMin: null, toMin: null, startByMin: 9 * 60 },
  late: { label: "After school / work (from 3)", fromMin: 15 * 60, toMin: null, startByMin: null },
};
