import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { addressLines, Letterhead } from "@/components/letterhead";
import { NoAccess } from "@/components/no-access";
import { PrintButton } from "@/components/print-button";
import { referralForLetter } from "@/db/referrals";
import { formatDate } from "@/lib/dates";
import { URGENCY_LABEL } from "@/lib/referrals";
import { audit, getContext } from "@/lib/session";

export const metadata: Metadata = { title: "Referral letter" };
type Props = PageProps<"/referrals/[id]/letter">;

export default function ReferralLetterPage({ params }: Props) {
  return (
    <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
      <Letter params={params} />
    </Suspense>
  );
}

/** The letter that goes to the specialist (fax, mail or with the patient). */
async function Letter({ params }: Pick<Props, "params">) {
  const { id } = await params;
  const ctx = await getContext();
  if (!ctx.can("patients.view")) return <NoAccess role={ctx.user.role} what="referrals" />;
  const d = await referralForLetter(ctx.db, ctx.practiceId, Number(id) || 0);
  if (!d) notFound();
  await audit(ctx, "print", "referral", d.r.id);
  const { r, patient: p, contact: c, provider: dr, insurance } = d;
  // "Dr. Priya Shah" → "Dr. Shah"
  const salutation = /^dr\.?\s/i.test(c.name) ? `Dr. ${c.name.trim().split(/\s+/).pop()}` : c.name;

  return (
    <div className="mx-auto max-w-3xl p-6 print:max-w-none print:p-0">
      <div className="mb-4 flex items-center print:hidden">
        <Link href={`/patients/${p.id}?tab=referrals`} className="text-xs text-muted hover:underline">← {p.firstName} {p.lastName}&apos;s referrals</Link>
        <div className="ml-auto"><PrintButton /></div>
      </div>
      <article className="card flex flex-col gap-4 p-8 text-[13px] leading-relaxed print:border-0 print:p-0">
        <Letterhead practice={ctx.practice} right={<div>{formatDate(r.sentOn)}</div>} />

        <div>
          <div className="font-semibold">{c.name}</div>
          {c.practiceName && <div>{c.practiceName}</div>}
          {c.address && <div>{c.address}</div>}
          {(c.phone || c.fax) && <div className="text-muted">{[c.phone && `Phone ${c.phone}`, c.fax && `Fax ${c.fax}`].filter(Boolean).join(" · ")}</div>}
        </div>

        <div className="rounded-md border border-line p-3">
          <div className="grid grid-cols-2 gap-x-6 gap-y-0.5">
            <div><span className="text-muted">Patient:</span> <strong>{p.firstName} {p.lastName}</strong></div>
            <div><span className="text-muted">Date of birth:</span> {p.birthDate ? formatDate(p.birthDate) : "—"}</div>
            <div><span className="text-muted">Phone:</span> {p.phone ?? "—"}</div>
            <div><span className="text-muted">Insurance:</span> {insurance ? `${insurance.carrier}${insurance.memberId ? ` · ID ${insurance.memberId}` : ""}` : "None on file"}</div>
            <div className="col-span-2"><span className="text-muted">Address:</span> {addressLines(p).join(", ") || "—"}</div>
          </div>
        </div>

        <p>Dear {salutation},</p>
        <p>
          I am referring <strong>{p.firstName} {p.lastName}</strong> to you for the following:
        </p>
        <p className="rounded-md bg-bg px-3 py-2 font-medium whitespace-pre-wrap">{r.reason}</p>
        <div className="grid grid-cols-2 gap-x-6">
          <div><span className="text-muted">Teeth:</span> {r.teeth || "—"}</div>
          <div><span className="text-muted">Urgency:</span> <span className={r.urgency === "urgent" ? "font-semibold text-danger print:text-ink" : ""}>{URGENCY_LABEL[r.urgency]}</span></div>
          <div className="col-span-2"><span className="text-muted">Medical alerts:</span> {p.medicalAlerts || "None noted"}</div>
          <div className="col-span-2"><span className="text-muted">Allergies:</span> {p.allergies || "None noted"}</div>
          <div className="col-span-2"><span className="text-muted">Enclosed:</span> {r.enclosures.length ? r.enclosures.join(", ") : "Nothing"}</div>
        </div>
        <p>
          Please send your findings and treatment report to our office{ctx.practice.phone ? ` at ${ctx.practice.phone}` : ""} so we can coordinate the rest of {p.preferredName ?? p.firstName}&apos;s care. Thank you for seeing this patient.
        </p>
        <div className="mt-4">
          <div>Sincerely,</div>
          <div className="mt-10 h-px w-64 bg-ink" />
          <div className="mt-1">{dr ? `Dr. ${dr.firstName} ${dr.lastName}, DDS` : ctx.practice.name}</div>
          {dr?.npi && <div className="text-[12px] text-muted">NPI {dr.npi}</div>}
        </div>
      </article>
    </div>
  );
}
