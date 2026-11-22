/*
 * Insurance estimate engine — pure, no I/O.
 *
 * For each procedure line, in order:
 *   allowed   = primary plan's fee-schedule amount (PPO) if lower than the office fee, else the office fee
 *   write-off = fee − allowed (contractual; the practice never collects it)
 *   primary   = (allowed − deductible applied) × coverage%, capped by remaining annual max
 *   secondary = its own normal benefit on the allowed amount, but never more than what is
 *               left after primary (standard coordination of benefits), capped by its max
 *   patient   = allowed − primary − secondary
 * Deductibles and annual maximums are consumed line by line, so order matters
 * (plans list phase 1 first).
 */

export const ESTIMATE_DISCLAIMER =
  "Insurance amounts are estimates based on the plan details on file and benefits used this year. The final amount is decided by the insurance company when the claim is processed; you are responsible for any difference.";

export type CoverageInput = {
  coverage: Partial<Record<string, number>>; // category -> percent
  deductibleExempt: string[];
  deductibleCents: number | null; // null = no deductible
  annualMaxCents: number | null; // null = no maximum
  usedCents: number; // benefits already paid/estimated this benefit year
  deductibleMetCents: number;
  allowedFees?: Record<number, number>; // procedureCodeId -> plan fee (PPO). Only primary's is used.
  label?: string;
};

export type LineInput = { id: number; procedureCodeId: number; category: string; feeCents: number };

export type LineEstimate = {
  id: number;
  feeCents: number;
  allowedCents: number;
  writeoffCents: number;
  deductibleCents: number; // deductible applied (primary)
  primaryCents: number;
  secondaryCents: number;
  insuranceCents: number;
  patientCents: number;
  coveragePct: number | null; // primary %
  notes: string[];
};

export type EstimateResult = {
  lines: LineEstimate[];
  totals: { feeCents: number; allowedCents: number; writeoffCents: number; primaryCents: number; secondaryCents: number; insuranceCents: number; patientCents: number };
  remaining: { primaryMaxCents: number | null; primaryDeductibleCents: number | null; secondaryMaxCents: number | null };
};

type Tracker = { cov: CoverageInput; maxLeft: number | null; dedLeft: number };

function tracker(cov: CoverageInput | null | undefined): Tracker | null {
  if (!cov) return null;
  return {
    cov,
    maxLeft: cov.annualMaxCents == null ? null : Math.max(0, cov.annualMaxCents - cov.usedCents),
    dedLeft: cov.deductibleCents == null ? 0 : Math.max(0, cov.deductibleCents - cov.deductibleMetCents),
  };
}

/** Normal benefit for one line under one plan; mutates the tracker. */
function benefit(t: Tracker, category: string, allowed: number, notes: string[], tag: string) {
  const pct = t.cov.coverage[category] ?? 0;
  if (pct <= 0) {
    notes.push(`${tag}: not covered`);
    return { pay: 0, ded: 0, pct };
  }
  let ded = 0;
  if (!t.cov.deductibleExempt.includes(category) && t.dedLeft > 0) {
    ded = Math.min(t.dedLeft, allowed);
    t.dedLeft -= ded;
    notes.push(`${tag}: deductible ${(ded / 100).toFixed(2)}`);
  }
  let pay = Math.round(((allowed - ded) * pct) / 100);
  if (t.maxLeft != null && pay > t.maxLeft) {
    pay = t.maxLeft;
    notes.push(`${tag}: annual max ${t.maxLeft === 0 ? "reached" : "nearly reached"}`);
  }
  return { pay, ded, pct };
}

export function estimate(lines: LineInput[], primary?: CoverageInput | null, secondary?: CoverageInput | null): EstimateResult {
  const p = tracker(primary);
  const s = tracker(secondary);
  const out: LineEstimate[] = [];

  for (const l of lines) {
    const notes: string[] = [];
    const planFee = primary?.allowedFees?.[l.procedureCodeId];
    const allowed = planFee != null && planFee < l.feeCents ? planFee : l.feeCents;
    const writeoff = l.feeCents - allowed;
    let primaryPay = 0;
    let ded = 0;
    let pct: number | null = null;
    if (p && allowed > 0) {
      const b = benefit(p, l.category, allowed, notes, "Primary");
      primaryPay = b.pay;
      ded = b.ded;
      pct = b.pct;
      if (p.maxLeft != null) p.maxLeft -= primaryPay;
    }
    let secondaryPay = 0;
    if (s && allowed > 0) {
      const b = benefit(s, l.category, allowed, notes, "Secondary");
      secondaryPay = Math.min(b.pay, allowed - primaryPay);
      if (s.maxLeft != null) s.maxLeft -= secondaryPay;
    }
    const insurance = primaryPay + secondaryPay;
    out.push({
      id: l.id,
      feeCents: l.feeCents,
      allowedCents: allowed,
      writeoffCents: writeoff,
      deductibleCents: ded,
      primaryCents: primaryPay,
      secondaryCents: secondaryPay,
      insuranceCents: insurance,
      patientCents: allowed - insurance,
      coveragePct: pct,
      notes,
    });
  }

  const sum = (k: keyof LineEstimate) => out.reduce((a, l) => a + (l[k] as number), 0);
  return {
    lines: out,
    totals: {
      feeCents: sum("feeCents"),
      allowedCents: sum("allowedCents"),
      writeoffCents: sum("writeoffCents"),
      primaryCents: sum("primaryCents"),
      secondaryCents: sum("secondaryCents"),
      insuranceCents: sum("insuranceCents"),
      patientCents: sum("patientCents"),
    },
    remaining: {
      primaryMaxCents: p?.maxLeft ?? null,
      primaryDeductibleCents: p ? p.dedLeft : null,
      secondaryMaxCents: s?.maxLeft ?? null,
    },
  };
}
