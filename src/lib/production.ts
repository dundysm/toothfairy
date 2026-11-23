/*
 * Scheduled production: what the booked visits are worth. Pure.
 *
 * A visit is worth the fees of the procedures attached to it, each credited
 * to that procedure's provider (an exam in the hygiene chair goes to the
 * dentist). A recall visit with nothing attached counts its recall type's
 * typical value, marked as an estimate. Anything else with nothing attached
 * counts zero and is flagged, so the total is never quietly padded.
 */

export type ProdAppt = { id: number; providerId: number; status: string; recallTypeId: number | null };
export type ProdProc = { appointmentId: number | null; providerId: number | null; status: string; feeCents: number };

export type ApptValue = { cents: number; estimated: boolean; byProvider: Record<number, number> };

/** Visits that don't count toward what's scheduled. Broken ones are reported as lost. */
export const NOT_SCHEDULED = new Set(["cancelled", "broken"]);

export function appointmentValues(appts: ProdAppt[], procs: ProdProc[], recallValue: Record<number, number>): Map<number, ApptValue> {
  const byAppt = new Map<number, ProdProc[]>();
  for (const p of procs) if (p.appointmentId != null && (p.status === "planned" || p.status === "completed")) byAppt.set(p.appointmentId, [...(byAppt.get(p.appointmentId) ?? []), p]);
  const out = new Map<number, ApptValue>();
  for (const a of appts) {
    const mine = byAppt.get(a.id) ?? [];
    const byProvider: Record<number, number> = {};
    if (mine.length) {
      for (const p of mine) {
        const who = p.providerId ?? a.providerId;
        byProvider[who] = (byProvider[who] ?? 0) + p.feeCents;
      }
      out.set(a.id, { cents: mine.reduce((t, p) => t + p.feeCents, 0), estimated: false, byProvider });
    } else if (a.recallTypeId != null && recallValue[a.recallTypeId] != null) {
      const v = recallValue[a.recallTypeId];
      out.set(a.id, { cents: v, estimated: true, byProvider: { [a.providerId]: v } });
    } else out.set(a.id, { cents: 0, estimated: false, byProvider: {} });
  }
  return out;
}

export type ProductionSummary = {
  totalCents: number;
  estimatedCents: number; // part of the total that comes from recall estimates
  byProvider: Record<number, number>;
  visits: number;
  emptyVisits: number; // counted, but nothing attached and no estimate
  lostCents: number; // broken visits
  lostVisits: number;
};

/** Add up a set of visits (a day, a week, one chair). */
export function summarize(appts: ProdAppt[], values: Map<number, ApptValue>): ProductionSummary {
  const s: ProductionSummary = { totalCents: 0, estimatedCents: 0, byProvider: {}, visits: 0, emptyVisits: 0, lostCents: 0, lostVisits: 0 };
  for (const a of appts) {
    const v = values.get(a.id);
    if (!v) continue;
    if (a.status === "broken") {
      s.lostCents += v.cents;
      s.lostVisits++;
      continue;
    }
    if (NOT_SCHEDULED.has(a.status)) continue;
    s.visits++;
    s.totalCents += v.cents;
    if (v.estimated) s.estimatedCents += v.cents;
    if (v.cents === 0) s.emptyVisits++;
    for (const [p, c] of Object.entries(v.byProvider)) s.byProvider[Number(p)] = (s.byProvider[Number(p)] ?? 0) + c;
  }
  return s;
}

/** A recall type's typical visit value: its own if set, else the fee of its first code. */
export function recallVisitValue(t: { visitFeeCents: number | null; codes: string[] }, feeOf: (code: string) => number | undefined): number | null {
  if (t.visitFeeCents != null) return t.visitFeeCents;
  for (const c of t.codes) {
    const f = feeOf(c);
    if (f != null) return f;
  }
  return null;
}

/** "71%" of goal, capped for the bar. */
export function goalPercent(cents: number, goalCents: number | null | undefined) {
  if (!goalCents || goalCents <= 0) return null;
  return Math.round((cents / goalCents) * 100);
}

/** Short money for tight spaces: $4.3k, $950. */
export function shortMoney(cents: number) {
  const d = cents / 100;
  if (Math.abs(d) >= 10_000) return `$${Math.round(d / 1000)}k`;
  if (Math.abs(d) >= 1000) return `$${(d / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return `$${Math.round(d)}`;
}
