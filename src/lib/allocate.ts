/*
 * Splitting one received payment across family members.
 *
 * - "auto": pay off whoever owes the oldest money first (FIFO across the
 *   family, same rule as aging); anything left over sits as a credit on
 *   the fallback patient (usually the guarantor or the patient in hand).
 * - "one": everything to a single patient.
 * - "custom": explicit amounts per patient, which must add up to the total.
 */

export type MemberDebt = {
  patientId: number;
  /** open (unpaid) charges, oldest first: postedOn + open cents */
  open: { postedOn: string; cents: number }[];
};

export type Allocation = { patientId: number; cents: number };

export type SplitRequest =
  | { mode: "auto"; fallbackPatientId: number }
  | { mode: "one"; patientId: number }
  | { mode: "custom"; amounts: Allocation[] };

export function allocatePayment(totalCents: number, members: MemberDebt[], req: SplitRequest): Allocation[] {
  if (!Number.isInteger(totalCents) || totalCents <= 0) throw new Error("Amount must be greater than zero");

  if (req.mode === "one") return [{ patientId: req.patientId, cents: totalCents }];

  if (req.mode === "custom") {
    const amounts = req.amounts.filter((a) => a.cents !== 0);
    if (amounts.some((a) => !Number.isInteger(a.cents) || a.cents < 0)) throw new Error("Split amounts can't be negative");
    const sum = amounts.reduce((s, a) => s + a.cents, 0);
    if (sum !== totalCents) throw new Error(`Split adds up to ${(sum / 100).toFixed(2)}, not ${(totalCents / 100).toFixed(2)}`);
    return merge(amounts);
  }

  // auto: oldest open charge across the whole family first
  const queue = members
    .flatMap((m) => m.open.filter((o) => o.cents > 0).map((o) => ({ patientId: m.patientId, ...o })))
    .sort((a, b) => a.postedOn.localeCompare(b.postedOn) || a.patientId - b.patientId);
  const out: Allocation[] = [];
  let left = totalCents;
  for (const q of queue) {
    if (!left) break;
    const take = Math.min(left, q.cents);
    out.push({ patientId: q.patientId, cents: take });
    left -= take;
  }
  if (left) out.push({ patientId: req.fallbackPatientId, cents: left });
  return merge(out);
}

function merge(list: Allocation[]): Allocation[] {
  const m = new Map<number, number>();
  for (const a of list) m.set(a.patientId, (m.get(a.patientId) ?? 0) + a.cents);
  return [...m.entries()].map(([patientId, cents]) => ({ patientId, cents }));
}

/**
 * Open charges per patient, FIFO within each patient: that patient's
 * credits pay off that patient's oldest charges first.
 */
export function openChargesByPatient(entries: { patientId: number; amountCents: number; postedOn: string }[]): MemberDebt[] {
  const byPatient = new Map<number, typeof entries>();
  for (const e of entries) byPatient.set(e.patientId, [...(byPatient.get(e.patientId) ?? []), e]);
  return [...byPatient.entries()].map(([patientId, es]) => {
    const debits = es
      .filter((e) => e.amountCents > 0)
      .sort((a, b) => a.postedOn.localeCompare(b.postedOn))
      .map((e) => ({ postedOn: e.postedOn, cents: e.amountCents }));
    let credit = -es.filter((e) => e.amountCents < 0).reduce((s, e) => s + e.amountCents, 0);
    for (const d of debits) {
      const applied = Math.min(credit, d.cents);
      d.cents -= applied;
      credit -= applied;
    }
    return { patientId, open: debits.filter((d) => d.cents > 0) };
  });
}
