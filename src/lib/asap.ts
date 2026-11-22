/*
 * ASAP list: patients who would take an earlier time. Pure: callers pass the
 * day's appointments and provider availability.
 */

import { DAY_NAMES, dayOfWeek, providerAvailable, type Interval, type ProviderAvail } from "./availability";

export type AsapPrefs = { days?: number[]; fromMin?: number | null; toMin?: number | null };

/** Does an opening on this date and time suit what the patient told us? Empty prefs = any time. */
export function prefsAllow(p: AsapPrefs | null | undefined, date: string, start: number, end: number) {
  if (!p) return true;
  if (p.days?.length && !p.days.includes(dayOfWeek(date))) return false;
  if (p.fromMin != null && start < p.fromMin) return false;
  if (p.toMin != null && end > p.toMin) return false;
  return true;
}

/** "Mon, Wed · after 2:00 PM" or "Any time". */
export function prefsLabel(p: AsapPrefs | null | undefined, label: (m: number) => string) {
  const parts: string[] = [];
  if (p?.days?.length) parts.push([1, 2, 3, 4, 5, 6, 0].filter((d) => p.days!.includes(d)).map((d) => DAY_NAMES[d].slice(0, 3)).join(", "));
  if (p?.fromMin != null && p?.toMin != null) parts.push(`${label(p.fromMin)}–${label(p.toMin)}`);
  else if (p?.fromMin != null) parts.push(`after ${label(p.fromMin)}`);
  else if (p?.toMin != null) parts.push(`before ${label(p.toMin)}`);
  return parts.length ? parts.join(" · ") : "Any time";
}

type Booked = { id: number; operatoryId: number; providerId: number; startMin: number; durationMin: number };

/**
 * The free time in a chair starting at `start`: up to the next appointment in
 * that chair or the end of the block of office hours, whichever comes first.
 * Null if the chair is taken then or the office is closed.
 */
export function openingAt(dayAppts: Booked[], hours: Interval[], operatoryId: number, start: number): Interval | null {
  const block = hours.find((h) => h.start <= start && start < h.end);
  if (!block) return null;
  const chair = dayAppts.filter((a) => a.operatoryId === operatoryId);
  if (chair.some((a) => a.startMin <= start && start < a.startMin + a.durationMin)) return null;
  const next = chair.filter((a) => a.startMin > start).reduce((m, a) => Math.min(m, a.startMin), Infinity);
  return { start, end: Math.min(block.end, next) };
}

export type AsapCandidate = { id: number; date: string; startMin: number; durationMin: number; providerId: number; prefs: AsapPrefs | null; since: string | null };
export type AsapFit<C extends AsapCandidate = AsapCandidate> = { candidate: C; providerId: number; sameProvider: boolean };

/**
 * ASAP appointments that could move into an opening: later than it, short
 * enough, inside the patient's preferences, with their own provider (or
 * another of the same kind) working and free. Their own provider first, then
 * whoever has waited longest, then whoever is booked furthest out.
 */
export function fitsOpening<C extends AsapCandidate>(
  opening: { date: string; start: number; end: number },
  cands: C[],
  opts: { providers: { id: number; kind: string }[]; avail: Record<number, ProviderAvail>; dayAppts: Booked[] },
): AsapFit<C>[] {
  const kindOf = new Map(opts.providers.map((p) => [p.id, p.kind]));
  const free = (providerId: number, start: number, end: number, self: number) =>
    (!opts.avail[providerId] || providerAvailable(opts.avail[providerId], opening.date, start, end).ok) &&
    !opts.dayAppts.some((a) => a.id !== self && a.providerId === providerId && a.startMin < end && start < a.startMin + a.durationMin);
  const out: AsapFit<C>[] = [];
  for (const c of cands) {
    const later = c.date > opening.date || (c.date === opening.date && c.startMin > opening.start);
    if (!later) continue;
    const end = opening.start + c.durationMin;
    if (end > opening.end) continue;
    if (!prefsAllow(c.prefs, opening.date, opening.start, end)) continue;
    const kind = kindOf.get(c.providerId);
    const options = [c.providerId, ...opts.providers.filter((p) => p.id !== c.providerId && p.kind === kind).map((p) => p.id)];
    const pid = options.find((p) => free(p, opening.start, end, c.id));
    if (pid == null) continue;
    out.push({ candidate: c, providerId: pid, sameProvider: pid === c.providerId });
  }
  return out.sort(
    (a, b) =>
      Number(b.sameProvider) - Number(a.sameProvider) ||
      (a.candidate.since ?? "9999").localeCompare(b.candidate.since ?? "9999") ||
      b.candidate.date.localeCompare(a.candidate.date) ||
      a.candidate.id - b.candidate.id,
  );
}

/** Length for a set of procedures: their usual minutes, rounded up to the slot size (at least one slot). */
export function minutesFor(mins: (number | null)[], slot: number) {
  const total = mins.reduce<number>((t, m) => t + (m ?? 0), 0);
  return Math.max(slot, Math.ceil(total / slot) * slot);
}

/** "Crown #30, MOD composite #3"-style reason from procedures. */
export function reasonFor(items: { abbr: string | null; code: string; tooth: string | null; surfaces: string | null; area: string | null }[]) {
  return items.map((i) => `${i.surfaces ? `${i.surfaces} ` : ""}${i.abbr ?? i.code}${i.tooth ? ` #${i.tooth}` : i.area ? ` ${i.area}` : ""}`).join(", ");
}

/** How a provider is named to patients, as in reminders: "Dr. Reyes" for dentists, full name otherwise. */
export function providerForPatients(p: { kind?: string; name: string } | undefined) {
  if (!p) return "";
  return p.kind === "dentist" ? `Dr. ${p.name.trim().split(/\s+/).pop()}` : p.name;
}
