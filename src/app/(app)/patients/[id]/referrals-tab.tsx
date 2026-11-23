"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { findPatients } from "@/app/actions";
import { saveReferredBy, setReferralStatus } from "@/app/referral-actions";
import { NewReferralDialog, ReferralButtons, ReferralStatusCell, ReferralStepDialog, specialtyLabel, type ContactOption } from "@/components/referral-dialogs";
import type { ReferralRow } from "@/db/referrals";
import { QuickAttach } from "@/components/documents-panel";
import { formatDate } from "@/lib/dates";
import { REFERRAL_SOURCES, type ReferralSource } from "@/lib/referrals";

type Info = {
  source: string | null;
  note: string | null;
  thankedOn: string | null;
  byPatientId: number | null;
  byPatientName: string | null;
  byContactId: number | null;
  byContactName: string | null;
  referred: { id: number; name: string; thankedOn: string | null }[];
};
type Hit = Awaited<ReturnType<typeof findPatients>>[number];

/** How the patient found us, whom they've referred, and specialists we've sent them to. */
export function ReferralsTab(props: {
  patient: { id: number; name: string };
  info: Info;
  rows: ReferralRow[];
  contacts: ContactOption[];
  dentists: { id: number; name: string }[];
  defaultProviderId: number | null;
  today: string;
  canEdit: boolean;
  reports: Record<number, { id: number; title: string }[]>;
}) {
  const { info, rows, today, canEdit } = props;
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [step, setStep] = useState<{ step: "scheduled" | "completed" | "declined" | "followup"; r: ReferralRow } | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [, start] = useTransition();
  const referrer = info.byPatientId ? { href: `/patients/${info.byPatientId}?tab=referrals`, name: info.byPatientName, thanks: `/referrals/thanks?patient=${info.byPatientId}` } : info.byContactId ? { href: `/referrals/specialists`, name: info.byContactName, thanks: `/referrals/thanks?doctor=${info.byContactId}` } : null;
  const unthanked = info.referred.filter((r) => !r.thankedOn);

  return (
    <div className="grid gap-4 xl:grid-cols-[2fr_3fr]">
      <div className="flex flex-col gap-4">
        <div className="card p-4 text-[13px]">
          <div className="flex items-center">
            <h2 className="text-[13px] font-semibold">How they found us</h2>
            {canEdit && !editing && <button className="ml-auto text-xs text-accent underline" onClick={() => setEditing(true)}>{info.source || referrer ? "Change" : "Record"}</button>}
          </div>
          {editing ? (
            <ReferredByForm patientId={props.patient.id} info={info} contacts={props.contacts} onDone={() => setEditing(false)} />
          ) : (
            <div className="mt-2 space-y-1">
              {referrer ? (
                <div>
                  Referred by {info.byPatientId ? "patient" : "Dr."} <Link className="font-medium hover:underline" href={referrer.href}>{info.byPatientId ? referrer.name : referrer.name?.replace(/^Dr\.?\s*/i, "")}</Link>
                </div>
              ) : (
                <div>{info.source ?? <span className="text-muted">Not recorded</span>}</div>
              )}
              {info.note && <div className="text-muted">“{info.note}”</div>}
              {referrer && (
                <div className="text-[12px]">
                  {info.thankedOn ? <span className="text-accent">Thanked {formatDate(info.thankedOn)}</span> : <span className="text-warn">Not thanked yet</span>}
                  {canEdit && !info.thankedOn && <Link className="ml-2 text-accent underline" href={referrer.thanks}>Thank-you letter</Link>}
                </div>
              )}
            </div>
          )}
        </div>

        {info.referred.length > 0 && (
          <div className="card p-4 text-[13px]">
            <div className="flex items-center">
              <h2 className="text-[13px] font-semibold">Has referred {info.referred.length} patient{info.referred.length === 1 ? "" : "s"}</h2>
              {canEdit && unthanked.length > 0 && <Link className="ml-auto text-xs text-accent underline" href={`/referrals/thanks?patient=${props.patient.id}`}>Thank-you letter ({unthanked.length})</Link>}
            </div>
            <ul className="mt-2 space-y-0.5">
              {info.referred.map((r) => (
                <li key={r.id} className="flex gap-2">
                  <Link className="flex-1 hover:underline" href={`/patients/${r.id}`}>{r.name}</Link>
                  <span className={`text-[12px] ${r.thankedOn ? "text-muted" : "text-warn"}`}>{r.thankedOn ? `thanked ${formatDate(r.thankedOn, { month: "short", day: "numeric", year: undefined })}` : "not thanked"}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <div className="card h-fit overflow-hidden">
        <div className="flex items-center border-b border-line px-4 py-2.5">
          <h2 className="text-[13px] font-semibold">Referred to specialists</h2>
          {canEdit && <button className="btn btn-sm ml-auto" onClick={() => setCreating(true)}>+ Refer to a specialist</button>}
        </div>
        {notice && <p className={`px-4 pt-2 text-[13px] ${notice.ok ? "text-accent" : "text-danger"}`}>{notice.text}</p>}
        <table className="table">
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="align-top">
                <td>
                  <div className="font-medium">{r.contactName}</div>
                  <div className="text-[11.5px] text-muted">{specialtyLabel(r.specialty)} · sent {formatDate(r.sentOn, { month: "short", day: "numeric", year: "numeric" })}</div>
                </td>
                <td className="text-[12.5px]">
                  {r.reason}
                  {r.teeth && <div className="text-[11.5px] text-muted">Teeth {r.teeth}</div>}
                  <div className="mt-1 flex flex-wrap gap-x-2 text-[11.5px]">
                    {(props.reports[r.id] ?? []).map((d) => (
                      <a key={d.id} className="text-accent underline" href={`/api/documents/${d.id}?v=view`} target="_blank" rel="noreferrer">📄 {d.title}</a>
                    ))}
                    {canEdit && <QuickAttach patientId={props.patient.id} referralId={r.id} category="referral_report" label={(props.reports[r.id] ?? []).length ? "+ report" : "Attach specialist report"} today={today} />}
                  </div>
                </td>
                <td className="text-[12.5px]"><ReferralStatusCell r={r} /></td>
                {canEdit && (
                  <td className="whitespace-nowrap">
                    <ReferralButtons r={r} onStep={(s) => setStep({ step: s, r })} onReopen={() => start(async () => { const res = await setReferralStatus(r.id, { status: "sent" }); setNotice(res.ok ? { ok: true, text: "Reopened." } : { ok: false, text: res.error }); })} />
                  </td>
                )}
              </tr>
            ))}
            {!rows.length && <tr><td className="py-6 text-center text-muted">No referrals out.</td></tr>}
          </tbody>
        </table>
      </div>

      {creating && (
        <NewReferralDialog
          patient={props.patient}
          contacts={props.contacts}
          dentists={props.dentists}
          defaultProviderId={props.defaultProviderId}
          today={today}
          onClose={() => setCreating(false)}
          onCreated={(id) => router.push(`/referrals/${id}/letter`)}
        />
      )}
      {step && <ReferralStepDialog step={step.step} r={step.r} today={today} onClose={() => setStep(null)} onDone={(m) => { setNotice({ ok: true, text: m }); setStep(null); }} />}
    </div>
  );
}

function ReferredByForm({ patientId, info, contacts, onDone }: { patientId: number; info: Info; contacts: ContactOption[]; onDone: () => void }) {
  const [source, setSource] = useState<ReferralSource | "">((info.byPatientId ? "Patient" : info.byContactId ? "Doctor" : (info.source as ReferralSource | null)) ?? "");
  const [byPatient, setByPatient] = useState<{ id: number; name: string } | null>(info.byPatientId ? { id: info.byPatientId, name: info.byPatientName ?? "" } : null);
  const [contactId, setContactId] = useState<number | null>(info.byContactId);
  const [note, setNote] = useState(info.note ?? "");
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    if (source !== "Patient" || byPatient || q.trim().length < 2) return;
    let live = true;
    const t = setTimeout(() => findPatients(q).then((r) => live && setHits(r.filter((h) => h.id !== patientId))), 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, source, byPatient, patientId]);

  function save() {
    start(async () => {
      const r = await saveReferredBy(patientId, {
        source: source || null,
        patientId: source === "Patient" ? (byPatient?.id ?? null) : null,
        contactId: source === "Doctor" ? contactId : null,
        note,
      });
      if (r.ok) onDone();
      else setError(r.error);
    });
  }

  return (
    <div className="mt-3 flex flex-col gap-3">
      <label className="flex flex-col gap-1">
        <span className="label">Source</span>
        <select className="input" value={source} onChange={(e) => setSource(e.target.value as ReferralSource | "")}>
          <option value="">Not recorded</option>
          {REFERRAL_SOURCES.map((x) => <option key={x}>{x}</option>)}
        </select>
      </label>
      {source === "Patient" && (
        <div>
          <span className="label">Referring patient</span>
          {byPatient ? (
            <div className="flex items-center gap-2">
              <span className="font-medium">{byPatient.name}</span>
              <button className="text-xs text-accent underline" onClick={() => setByPatient(null)}>change</button>
            </div>
          ) : (
            <>
              <input className="input" placeholder="Search name, chart # or phone" value={q} onChange={(e) => setQ(e.target.value)} />
              <ul className="mt-1 divide-y divide-line">
                {hits.map((h) => (
                  <li key={h.id}>
                    <button className="w-full px-1 py-1 text-left hover:bg-bg" onClick={() => setByPatient({ id: h.id, name: `${h.firstName} ${h.lastName}` })}>{h.firstName} {h.lastName} <span className="text-muted">#{h.chartNo}</span></button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      {source === "Doctor" && (
        <label className="flex flex-col gap-1">
          <span className="label">Referring doctor</span>
          <select className="input" value={contactId ?? ""} onChange={(e) => setContactId(Number(e.target.value) || null)}>
            <option value="">Pick one (add doctors under Referrals → Specialists)</option>
            {contacts.filter((c) => c.active || c.id === contactId).map((c) => <option key={c.id} value={c.id}>{c.name}{c.practiceName ? ` · ${c.practiceName}` : ""}</option>)}
          </select>
        </label>
      )}
      <label className="flex flex-col gap-1">
        <span className="label">Note</span>
        <input className="input" value={note} maxLength={300} placeholder="e.g. Saw the billboard on Route 9" onChange={(e) => setNote(e.target.value)} />
      </label>
      {error && <p className="text-danger">{error}</p>}
      <div className="flex gap-2">
        <button className="btn btn-primary btn-sm" disabled={pending} onClick={save}>Save</button>
        <button className="btn btn-sm" onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}
