import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { PrintButton } from "@/components/print-button";
import { totalFee, type Person } from "@/lib/claim-data";
import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";
import { audit, getContext } from "@/lib/session";
import { getClaim } from "@/server/claims";
import { correctionRemark } from "@/lib/claim-correction";

/*
 * Printable claim with every field the ADA Dental Claim Form asks for, grouped
 * the same way (header / insurance / policyholder / patient / procedures /
 * billing dentist / treating dentist). It is not a reproduction of the ADA
 * form itself — for payers that require the official form, print onto
 * licensed ADA forms (field positions to be added) or send electronically.
 */

export const metadata: Metadata = { title: "Claim (print)" };
type Props = PageProps<"/claims/[id]/print">;

export default function PrintClaimPage({ params }: Props) {
  return (
    <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
      <PrintClaim params={params} />
    </Suspense>
  );
}

function Field({ n, label, children }: { n?: string; label: string; children: React.ReactNode }) {
  return (
    <div className="border-b border-line py-1">
      <div className="text-[10px] text-muted uppercase">{n && <span className="mr-1">{n}.</span>}{label}</div>
      <div className="min-h-[18px] text-[12px]">{children || <span className="text-muted">—</span>}</div>
    </div>
  );
}

const addr = (p: { address1: string | null; city: string | null; state: string | null; zip: string | null }) =>
  [p.address1, [p.city, p.state].filter(Boolean).join(", "), p.zip].filter(Boolean).join(" ");
const name = (p: Person) => `${p.lastName}, ${p.firstName}`;

async function PrintClaim({ params }: Pick<Props, "params">) {
  const { id } = await params;
  const ctx = await getContext();
  if (!ctx.can("ledger.view")) return <NoAccess role={ctx.user.role} what="claims" />;
  const d = await getClaim(ctx, Number(id));
  if (!d) notFound();
  await audit(ctx, "print", "claim", d.claim.id);
  const c = d.data;
  const remarks = correctionRemark(d.claim.replacesClaimId, d.claim.replacesPayerClaimNumber);

  return (
    <div className="mx-auto max-w-4xl p-6 print:max-w-none print:p-0">
      <div className="mb-4 flex items-center print:hidden">
        <Link href={`/claims/${c.id}`} className="text-xs text-muted hover:underline">← Back to claim</Link>
        <div className="ml-auto"><PrintButton /></div>
      </div>
      <article className="card p-6 print:border-0 print:p-0">
        <header className="flex items-start justify-between border-b-2 border-ink pb-2">
          <div className="text-[16px] font-semibold">Dental Claim</div>
          <div className="text-right text-[12px]">
            Claim #{c.id} · {formatDate(ctx.today)}
            <div>
              {c.kind === "predetermination" ? "☑ Predetermination / pre-authorization  ☐ Statement of actual services" : "☐ Predetermination  ☑ Statement of actual services"}
            </div>
            {c.frequency === "7" && <div className="font-semibold">CORRECTED CLAIM{c.originalPayerClaimNumber ? ` — original payer claim #${c.originalPayerClaimNumber}` : ""}</div>}
          </div>
        </header>

        <div className="mt-3 grid grid-cols-2 gap-x-6">
          <section>
            <h2 className="mt-1 text-[11px] font-semibold uppercase">Insurance company</h2>
            <Field n="3" label="Company name and address">{c.payer.name}{c.payer.address ? ` — ${c.payer.address}` : ""}</Field>
            <Field label="Payer ID">{c.payer.payerId}</Field>
            {c.otherCoverage && (
              <>
                <h2 className="mt-3 text-[11px] font-semibold uppercase">Other coverage</h2>
                <Field n="4" label="Dental benefits with another plan">Yes — {c.otherCoverage.payerName} paid {money(c.otherCoverage.paidCents)}</Field>
                <Field n="5" label="Policyholder of other plan">{name(c.otherCoverage.subscriber)}</Field>
                <Field n="9" label="Other plan member ID / group">{c.otherCoverage.memberId} / {c.otherCoverage.groupNumber}</Field>
                <Field n="10" label="Patient's relationship">{c.otherCoverage.relationship}</Field>
              </>
            )}
            <h2 className="mt-3 text-[11px] font-semibold uppercase">Policyholder / subscriber</h2>
            <Field n="12" label="Name and address">{name(c.subscriber)} — {addr(c.subscriber)}</Field>
            <div className="grid grid-cols-2 gap-x-3">
              <Field n="13" label="Date of birth / sex">{formatDate(c.subscriber.birthDate)} · {c.subscriber.sex}</Field>
              <Field n="15" label="Subscriber ID">{c.memberId}</Field>
              <Field n="16" label="Plan / group number">{c.groupNumber}</Field>
              <Field n="17" label="Employer">{c.employer}</Field>
            </div>
          </section>
          <section>
            <h2 className="mt-1 text-[11px] font-semibold uppercase">Patient</h2>
            <Field n="18" label="Relationship to policyholder">{c.relationship}</Field>
            <Field n="20" label="Name and address">{name(c.patient)} — {addr(c.patient)}</Field>
            <div className="grid grid-cols-2 gap-x-3">
              <Field n="21" label="Date of birth / sex">{formatDate(c.patient.birthDate)} · {c.patient.sex}</Field>
              <Field n="23" label="Patient account #">{c.patient.chartNo}</Field>
            </div>
            <h2 className="mt-3 text-[11px] font-semibold uppercase">Billing dentist</h2>
            <Field n="48" label="Name and address">{c.practice.billingName || c.practice.name} — {addr(c.practice)}</Field>
            <div className="grid grid-cols-3 gap-x-3">
              <Field n="49" label="NPI">{c.practice.npi}</Field>
              <Field n="51" label="TIN">{c.practice.taxId}</Field>
              <Field n="52" label="Phone">{c.practice.phone}</Field>
            </div>
            <h2 className="mt-3 text-[11px] font-semibold uppercase">Treating dentist</h2>
            <div className="grid grid-cols-2 gap-x-3">
              <Field n="53" label="Name">{c.provider ? `${c.provider.firstName} ${c.provider.lastName}, DDS` : ""}</Field>
              <Field n="54" label="NPI">{c.provider?.npi}</Field>
            </div>
          </section>
        </div>

        <h2 className="mt-4 text-[11px] font-semibold uppercase">Record of services provided</h2>
        <table className="mt-1 w-full border-collapse text-[12px]">
          <thead>
            <tr className="border-y border-ink text-left text-[10px] uppercase">
              <th className="py-1">#</th>
              <th>24. Date</th>
              <th>25. Area</th>
              <th>27. Tooth</th>
              <th>28. Surface</th>
              <th>29. Code</th>
              <th>30. Description</th>
              <th className="text-right">31. Fee</th>
            </tr>
          </thead>
          <tbody>
            {c.lines.map((l) => (
              <tr key={l.lineNo} className="border-b border-line">
                <td className="py-1">{l.lineNo}</td>
                <td>{l.serviceDate ? formatDate(l.serviceDate) : ""}</td>
                <td>{l.area ?? ""}</td>
                <td>{l.tooth ?? ""}</td>
                <td>{l.surfaces ?? ""}</td>
                <td className="font-mono">{l.code}</td>
                <td>{l.description}</td>
                <td className="text-right tabular-nums">{money(l.feeCents)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="font-semibold">
              <td colSpan={7} className="pt-1 text-right">33. Total fee</td>
              <td className="pt-1 text-right tabular-nums">{money(totalFee(c))}</td>
            </tr>
          </tfoot>
        </table>

        {(remarks || c.remarks) && (
          <div className="mt-3 border border-ink px-2 py-1 text-[12px]">
            <div className="text-[10px] font-semibold uppercase">35. Remarks</div>
            {remarks && <div>{remarks}</div>}
            {c.remarks && <div className="whitespace-pre-wrap">{c.remarks}</div>}
          </div>
        )}

        <div className="mt-6 grid grid-cols-2 gap-8 text-[11px]">
          <div>
            <div className="h-8" />
            <div className="border-t border-ink pt-1">36. Patient/guardian signature — signature on file</div>
          </div>
          <div>
            <div className="h-8" />
            <div className="border-t border-ink pt-1">37. Subscriber authorizes payment to dentist — signature on file</div>
          </div>
        </div>
      </article>
    </div>
  );
}
