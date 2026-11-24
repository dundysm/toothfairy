import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { formatDate, localISODate } from "@/lib/dates";
import { money } from "@/lib/money";
import { audit, getContext } from "@/lib/session";
import { CLAIM_STATUS } from "@/lib/status";
import { getClaim } from "@/server/claims";
import { ClaimWorkbench } from "./claim-workbench";
import { DocumentsPanel } from "@/components/documents-panel";
import { listDocuments } from "@/db/doc-store";
import { toDocView } from "@/server/documents";

export const metadata: Metadata = { title: "Claim" };

type Props = PageProps<"/claims/[id]">;

export default function ClaimPage({ params }: Props) {
  return (
    <Suspense fallback={<div className="p-6 text-muted">Loading claim…</div>}>
      <ClaimView params={params} />
    </Suspense>
  );
}

async function ClaimView({ params }: Pick<Props, "params">) {
  const { id } = await params;
  const ctx = await getContext();
  if (!ctx.can("ledger.view")) return <NoAccess role={ctx.user.role} what="claims" />;
  const d = await getClaim(ctx, Number(id));
  if (!d) notFound();
  await audit(ctx, "view", "claim", d.claim.id, { patientId: d.patient.id });

  const c = d.claim;
  const isPredet = c.kind === "predetermination";
  const st = CLAIM_STATUS[c.status];
  const totals = d.lines.reduce(
    (a, l) => ({
      fee: a.fee + l.feeCents,
      expected: a.expected + l.expectedCents,
      paid: a.paid + (l.paidCents ?? 0),
      writeoff: a.writeoff + (l.writeoffCents ?? 0),
      approved: a.approved + (l.approvedCents ?? 0),
      prior: a.prior + (l.priorPaidCents ?? 0),
    }),
    { fee: 0, expected: 0, paid: 0, writeoff: 0, approved: 0, prior: 0 },
  );
  const adjudicated = c.status === "paid" || c.status === "denied";
  const errors = d.issues.filter((i) => i.level === "error");
  const warnings = d.issues.filter((i) => i.level === "warning");

  return (
    <div className="flex flex-col gap-4 p-6">
      <div>
        <Link href="/claims" className="text-xs text-muted hover:underline">← Claims</Link>
        <div className="mt-1 flex flex-wrap items-start gap-x-8 gap-y-2">
          <div>
            <h1 className="flex items-center gap-2 text-[20px] font-semibold tracking-tight">
              {isPredet ? "Pre-authorization" : c.ordinal === 2 ? "Secondary claim" : "Claim"} #{c.id}
              <span className={`chip ${st.cls}`}>{st.label}</span>
            </h1>
            <div className="text-[13px] text-muted">
              <Link href={`/patients/${d.patient.id}?tab=claims`} className="hover:underline">{d.patient.firstName} {d.patient.lastName}</Link> · Chart #{d.patient.chartNo} · created {formatDate(localISODate(c.createdAt, ctx.practice.timezone))}
            </div>
          </div>
          <dl className="grid grid-cols-[auto_auto] gap-x-3 gap-y-0.5 text-[13px]">
            <dt className="text-muted">Payer</dt>
            <dd>{d.carrier.name} {d.carrier.payerId && <span className="text-muted">({d.carrier.payerId})</span>}</dd>
            <dt className="text-muted">Member</dt>
            <dd>{d.data.memberId ?? "—"} · group {d.data.groupNumber ?? "—"}</dd>
            <dt className="text-muted">Subscriber</dt>
            <dd>{d.data.subscriber.firstName} {d.data.subscriber.lastName} ({d.data.relationship})</dd>
          </dl>
          <dl className="grid grid-cols-[auto_auto] gap-x-3 gap-y-0.5 text-[13px]">
            <dt className="text-muted">Dentist</dt>
            <dd>{d.provider ? `${d.provider.firstName} ${d.provider.lastName}` : "—"}</dd>
            <dt className="text-muted">Sent</dt>
            <dd>{c.sentAt ? `${formatDate(localISODate(c.sentAt, ctx.practice.timezone))} (${c.sendMethod})` : "Not yet"}</dd>
            {c.payerClaimNumber && (
              <>
                <dt className="text-muted">Payer claim #</dt>
                <dd>{c.payerClaimNumber}</dd>
              </>
            )}
            {d.primaryClaim && (
              <>
                <dt className="text-muted">Primary claim</dt>
                <dd><Link className="underline" href={`/claims/${d.primaryClaim.id}`}>#{d.primaryClaim.id}</Link></dd>
              </>
            )}
            {d.secondaryClaim && (
              <>
                <dt className="text-muted">Secondary claim</dt>
                <dd><Link className="underline" href={`/claims/${d.secondaryClaim.id}`}>#{d.secondaryClaim.id}</Link></dd>
              </>
            )}
          </dl>
        </div>
      </div>

      {c.status === "draft" && (errors.length > 0 || warnings.length > 0) && (
        <div className={`card px-4 py-3 text-[13px] ${errors.length ? "border-danger/40" : "border-warn/40"}`}>
          <div className={`font-semibold ${errors.length ? "text-danger" : "text-warn"}`}>
            {errors.length ? `${errors.length} problem${errors.length === 1 ? "" : "s"} to fix before sending` : "Ready to send, with notes"}
          </div>
          <ul className="mt-1 list-disc pl-5">
            {errors.map((i, k) => <li key={`e${k}`} className="text-danger"><strong>{i.where}:</strong> {i.message}</li>)}
            {warnings.map((i, k) => <li key={`w${k}`} className="text-warn"><strong>{i.where}:</strong> {i.message}</li>)}
          </ul>
        </div>
      )}
      {c.status === "draft" && !d.issues.length && (
        <div className="card border-accent/40 bg-accent-soft px-4 py-2.5 text-[13px] text-accent">Claim check passed — ready to send.</div>
      )}

      <ClaimWorkbench
        claimId={c.id}
        status={c.status}
        kind={c.kind}
        today={ctx.today}
        canManage={ctx.can("claims.manage")}
        canPost={ctx.can("claims.manage") && ctx.can("ledger.post")}
        canCreateSecondary={d.canCreateSecondary}
        hasErrors={errors.length > 0}
        lines={d.lines.map((l) => ({
          id: l.id,
          code: l.code,
          description: l.description,
          where: [l.tooth ?? l.area, l.surfaces].filter(Boolean).join(" "),
          serviceDate: l.serviceDate,
          feeCents: l.feeCents,
          expectedCents: l.expectedCents,
          priorPaidCents: l.priorPaidCents,
          paidCents: l.paidCents,
          writeoffCents: l.writeoffCents,
          deductibleCents: l.deductibleCents,
          denialReason: l.denialReason,
          approvedCents: l.approvedCents,
        }))}
        totals={totals}
        adjudicated={adjudicated}
      />

      {d.payments.length > 0 && (
        <section className="card overflow-hidden">
          <h2 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Ledger entries from this claim</h2>
          <table className="table">
            <tbody>
              {d.payments.map((p) => (
                <tr key={p.id} className={p.reversesId ? "text-muted" : ""}>
                  <td className="whitespace-nowrap">{formatDate(p.postedOn)}</td>
                  <td>{p.description}</td>
                  <td className="text-right tabular-nums">{money(p.amountCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {(c.paymentReference || c.remittanceId) && (
            <p className="px-4 py-2 text-xs text-muted">
              {c.paymentReference && <>Reference: {c.paymentReference}</>}
              {c.remittanceId && <>{c.paymentReference ? " · " : ""}Posted from <Link className="underline" href={`/claims/era/${c.remittanceId}`}>ERA #{c.remittanceId}</Link></>}
            </p>
          )}
        </section>
      )}

      <DocumentsPanel
        patientId={d.patient.id}
        docs={(await listDocuments(ctx.db, ctx.practiceId, { claimId: c.id })).map(toDocView)}
        today={ctx.today}
        canEdit={ctx.can("patients.edit")}
        title="Attachments (x-rays, narratives, EOBs)"
        compact
        defaultCategory="claim_attachment"
        link={{ claimId: c.id }}
      />
    </div>
  );
}
