"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { setReferralStatus } from "@/app/referral-actions";
import { ReferralButtons, ReferralStatusCell, ReferralStepDialog, specialtyLabel } from "@/components/referral-dialogs";
import type { ReferralRow, ReferralView } from "@/db/referrals";
import { formatDate } from "@/lib/dates";

const INTRO: Record<ReferralView, string> = {
  attention: "Referrals that need a call: nobody booked with the specialist in time (2 days if urgent, a week if within two weeks, else two weeks), or the visit was over a week ago and no report has come back. Logging a follow-up restarts the clock.",
  open: "Every referral still waiting on the patient or the specialist.",
  done: "Seen or declined.",
};

export function ReferralList({ rows, view, contacts, contactId, today, canEdit }: { rows: ReferralRow[]; view: ReferralView; contacts: { id: number; name: string }[]; contactId: number | null; today: string; canEdit: boolean }) {
  const router = useRouter();
  const [step, setStep] = useState<{ step: "scheduled" | "completed" | "declined" | "followup"; r: ReferralRow } | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [, start] = useTransition();

  return (
    <div className="p-6">
      <div className="flex flex-wrap items-center gap-3">
        <p className="max-w-3xl text-[13px] text-muted">{INTRO[view]} Refer a patient from their Referrals tab.</p>
        <select className="input ml-auto w-56 py-1 text-[12.5px]" aria-label="Specialist" value={contactId ?? ""} onChange={(e) => router.push(`/referrals?view=${view}${e.target.value ? `&to=${e.target.value}` : ""}`)}>
          <option value="">All specialists</option>
          {contacts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </div>
      {notice && (
        <div className={`mt-3 rounded-md border px-3 py-2 text-[13px] ${notice.ok ? "border-accent/30 bg-accent-soft text-accent" : "border-danger/30 bg-danger-soft text-danger"}`}>
          {notice.text} <button className="ml-2 underline" onClick={() => setNotice(null)}>dismiss</button>
        </div>
      )}
      <div className="card mt-3 overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th>Patient</th>
              <th>Referred to</th>
              <th>For</th>
              <th>Sent</th>
              <th>Status</th>
              {canEdit && <th />}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="align-top">
                <td>
                  <Link className="font-medium hover:underline" href={`/patients/${r.patientId}?tab=referrals`}>{r.patientName}</Link>
                  <div className="text-[11px] text-muted">#{r.chartNo}{r.phone ? ` · ${r.phone}` : ""}</div>
                </td>
                <td className="text-[12.5px]">
                  {r.contactName}
                  <div className="text-[11px] text-muted">{specialtyLabel(r.specialty)}{r.contactPhone ? ` · ${r.contactPhone}` : ""}</div>
                </td>
                <td className="max-w-xs text-[12.5px]">{r.reason}{r.teeth && <div className="text-[11px] text-muted">Teeth {r.teeth}</div>}</td>
                <td className="text-[12.5px] whitespace-nowrap">{formatDate(r.sentOn, { month: "short", day: "numeric", year: undefined })}{r.providerAbbr ? <div className="text-[11px] text-muted">{r.providerAbbr}</div> : null}</td>
                <td className="text-[12.5px]"><ReferralStatusCell r={r} /></td>
                {canEdit && (
                  <td className="whitespace-nowrap">
                    <ReferralButtons r={r} onStep={(s) => setStep({ step: s, r })} onReopen={() => start(async () => { const res = await setReferralStatus(r.id, { status: "sent" }); setNotice(res.ok ? { ok: true, text: `${r.patientName}: reopened.` } : { ok: false, text: res.error }); })} />
                  </td>
                )}
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={canEdit ? 6 : 5} className="py-8 text-center text-muted">{view === "attention" ? "No referrals need a follow-up." : "No referrals here."}</td></tr>}
          </tbody>
        </table>
      </div>
      {step && <ReferralStepDialog step={step.step} r={step.r} today={today} onClose={() => setStep(null)} onDone={(m) => { setNotice({ ok: true, text: `${step.r.patientName}: ${m.toLowerCase()}` }); setStep(null); }} />}
    </div>
  );
}
