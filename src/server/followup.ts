import type { UnscheduledRow } from "@/db/followup";
import { estimate } from "@/lib/estimate";
import type { Ctx } from "@/lib/session";
import type { FollowupBenefits } from "@/lib/treatment-followup";
import { getCoverageInputs } from "@/server/plans";

export type FollowupRow = UnscheduledRow & { benefits: FollowupBenefits | null };

/**
 * Add each patient's insurance picture: primary benefits left this year,
 * deductible still to meet, and the estimated insurance / patient split of
 * the unbooked treatment (same engine as treatment plans). Null = no insurance.
 */
export async function withBenefits(ctx: Ctx, rows: UnscheduledRow[]): Promise<FollowupRow[]> {
  const out: FollowupRow[] = [];
  for (const r of rows) {
    const cov = await getCoverageInputs(ctx, r.patientId);
    if (!cov.primary) {
      out.push({ ...r, benefits: null });
      continue;
    }
    const est = estimate(r.items.map((i) => ({ id: i.id, procedureCodeId: i.procedureCodeId, category: i.category, feeCents: i.feeCents })), cov.primary, cov.secondary);
    const p = cov.summaries.find((s) => s.ordinal === 1);
    out.push({
      ...r,
      benefits: {
        label: cov.primary.label ?? "Insurance",
        remainingCents: p?.remainingCents ?? null,
        deductibleLeftCents: Math.max(0, (p?.deductibleCents ?? 0) - (p?.deductibleMetCents ?? 0)),
        insuranceCents: est.totals.insuranceCents,
        patientCents: est.totals.patientCents,
        writeoffCents: est.totals.writeoffCents,
      },
    });
  }
  return out;
}
