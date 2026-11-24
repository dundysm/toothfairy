import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { NoAccess } from "@/components/no-access";
import { getRemittance, planFor, postingDate } from "@/db/era";
import { remitLineSummary } from "@/lib/era";
import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";
import { METHOD_LABEL, PLB_LABEL } from "@/lib/x12-835";
import { audit, getContext } from "@/lib/session";
import { EraReview } from "./era-review";

export const metadata: Metadata = { title: "ERA" };

export default function EraPage({ params }: PageProps<"/claims/era/[id]">) {
  return (
    <div className="p-6">
      <Suspense fallback={<div className="text-muted">Loading…</div>}>
        <Era params={params} />
      </Suspense>
    </div>
  );
}

async function Era({ params }: Pick<PageProps<"/claims/era/[id]">, "params">) {
  const ctx = await getContext();
  if (!ctx.can("ledger.view")) return <NoAccess role={ctx.user.role} what="remittances" />;
  const rid = Number((await params).id);
  if (!Number.isInteger(rid) || rid <= 0) notFound();
  const row = await getRemittance(ctx.db, ctx.practiceId, rid);
  if (!row) notFound();
  const plan = await planFor(ctx.db, ctx.practiceId, row);
  await audit(ctx, "view", "remittance", row.id);
  const r = row.data;
  const paidOn = postingDate(row.paymentDate, ctx.today, ctx.practice.closedThrough);

  return (
    <div className="flex flex-col gap-4">
      <div>
        <Link href="/claims/era" className="text-xs text-muted hover:underline">← ERAs</Link>
        <h1 className="mt-1 flex flex-wrap items-center gap-2 text-[17px] font-semibold tracking-tight">
          {r.payerName ?? "Remittance"} — {money(row.paymentCents)}
          <span className={`rounded px-2 py-0.5 text-[12px] font-medium ${row.status === "done" ? "bg-accent-soft text-accent" : "bg-warn-soft text-warn"}`}>{row.status === "done" ? "Done" : "Open"}</span>
        </h1>
        <p className="text-[13px] text-muted">
          {METHOD_LABEL[r.method] ?? r.method} {r.traceNumber && `#${r.traceNumber}`} · paid {formatDate(r.paymentDate)} · {r.claims.length} claim{r.claims.length === 1 ? "" : "s"}
          {r.payeeName && ` · to ${r.payeeName}${r.payeeNpi ? ` (NPI ${r.payeeNpi})` : ""}`} · file {row.fileName}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Payment" value={money(row.paymentCents)} />
        <Stat label="Claims paid" value={money(plan.claimTotalCents)} />
        <Stat label="Provider adjustments" value={plan.providerAdjustmentCents ? money(-plan.providerAdjustmentCents) : money(0)} />
        <Stat label="Adds up" value={plan.balances ? "Yes" : "No"} warn={!plan.balances} />
      </div>

      {r.providerAdjustments.length > 0 && (
        <section className="card px-4 py-3 text-[13px]">
          <h2 className="font-semibold">Provider-level adjustments</h2>
          <ul className="mt-1">
            {r.providerAdjustments.map((p, i) => (
              <li key={i}>
                {p.cents < 0 ? "+" : "−"}{money(Math.abs(p.cents))} · {PLB_LABEL[p.reason] ?? `code ${p.reason}`}{p.reference ? ` (${p.reference})` : ""}
              </li>
            ))}
          </ul>
          <p className="mt-1 text-[12px] text-muted">These aren&apos;t tied to one claim, so they aren&apos;t posted automatically. Post interest as income or an overpayment recovery against the claim it came from.</p>
        </section>
      )}

      <EraReview
        remittanceId={row.id}
        status={row.status}
        paidOn={paidOn}
        canPost={ctx.can("claims.manage") && ctx.can("ledger.post")}
        claims={plan.claims.map((c) => ({
          index: c.index,
          claimId: c.claimId,
          patientName: c.patientName,
          patientControl: c.remit.patientControl,
          status: c.remit.status,
          payerClaimNumber: c.remit.payerClaimNumber,
          chargeCents: c.remit.chargeCents,
          paidCents: c.remit.paidCents,
          patientRespCents: c.remit.patientRespCents,
          state: c.state,
          problem: c.problem,
          warnings: c.warnings,
          remarks: c.remit.remarks,
          lines: c.lines.length
            ? c.lines.map((l) => ({ code: l.code, feeCents: l.feeCents, paidCents: l.paidCents, writeoffCents: l.writeoffCents, deductibleCents: l.deductibleCents, patientCents: l.patientCents, denialReason: l.denialReason, adjustments: l.adjustments, remarks: l.remarks }))
            : c.remit.lines.map(remitLineSummary),
        }))}
      />
    </div>
  );
}

function Stat({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className="card px-4 py-3">
      <div className="text-[11px] text-muted">{label}</div>
      <div className={`text-[16px] font-semibold tabular-nums ${warn ? "text-warn" : ""}`}>{value}</div>
    </div>
  );
}
