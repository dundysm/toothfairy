"use client";

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { newReferral, referralFollowUp, setReferralStatus } from "@/app/referral-actions";
import type { ReferralRow } from "@/db/referrals";
import { formatDate } from "@/lib/dates";
import { REFERRAL_ENCLOSURES, REFERRAL_STATUS_LABEL, SPECIALTIES, URGENCY_LABEL, type Specialty, type Urgency } from "@/lib/referrals";

export const REF_ALERT_CLASS = { danger: "text-danger", warn: "text-warn", ok: "text-accent", info: "text-muted" } as const;
const short = (d: string) => formatDate(d, { month: "short", day: "numeric", year: undefined });

function useEscape(onClose: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
}

function Modal({ title, sub, onClose, children }: { title: string; sub?: string; onClose: () => void; children: React.ReactNode }) {
  useEscape(onClose);
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-auto bg-black/30 py-16" onMouseDown={onClose}>
      <div onMouseDown={(e) => e.stopPropagation()} className="card w-[520px] p-5 text-[13px] shadow-xl">
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-[15px] font-semibold">{title}</h2>
            {sub && <p className="text-xs text-muted">{sub}</p>}
          </div>
          <button className="text-muted hover:text-ink" onClick={onClose} aria-label="Close">✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- new referral

export type ContactOption = { id: number; name: string; practiceName: string | null; specialty: string; active: boolean };

export function NewReferralDialog(props: { patient: { id: number; name: string }; contacts: ContactOption[]; dentists: { id: number; name: string }[]; defaultProviderId: number | null; today: string; onClose: () => void; onCreated: (id: number) => void }) {
  const active = props.contacts.filter((c) => c.active);
  const [contactId, setContactId] = useState<number | null>(active[0]?.id ?? null);
  const [providerId, setProviderId] = useState<number | null>(props.defaultProviderId ?? props.dentists[0]?.id ?? null);
  const [reason, setReason] = useState("");
  const [teeth, setTeeth] = useState("");
  const [urgency, setUrgency] = useState<Urgency>("routine");
  const [enclosures, setEnclosures] = useState<string[]>(["Radiographs"]);
  const [sentOn, setSentOn] = useState(props.today);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function save() {
    if (!contactId) return;
    start(async () => {
      const r = await newReferral({ patientId: props.patient.id, contactId, providerId, reason, teeth, urgency, enclosures: enclosures as (typeof REFERRAL_ENCLOSURES)[number][], sentOn });
      if (r.ok && r.id) props.onCreated(r.id);
      else if (!r.ok) setError(r.error);
    });
  }

  return (
    <Modal title="Refer to a specialist" sub={props.patient.name} onClose={props.onClose}>
      {!active.length ? (
        <p className="mt-4 text-muted">Add specialists first (<Link className="underline" href="/referrals/specialists">Referrals → Specialists</Link>).</p>
      ) : (
        <div className="mt-3 grid grid-cols-2 gap-3">
          <label className="col-span-2 flex flex-col gap-1">
            <span className="label">Specialist</span>
            <select className="input" value={contactId ?? ""} onChange={(e) => setContactId(Number(e.target.value))}>
              {Object.entries(SPECIALTIES).map(([k, label]) => {
                const list = active.filter((c) => c.specialty === k);
                return list.length ? (
                  <optgroup key={k} label={label}>
                    {list.map((c) => <option key={c.id} value={c.id}>{c.name}{c.practiceName ? ` · ${c.practiceName}` : ""}</option>)}
                  </optgroup>
                ) : null;
              })}
            </select>
          </label>
          <label className="col-span-2 flex flex-col gap-1">
            <span className="label">Reason</span>
            <textarea className="input min-h-16" value={reason} maxLength={500} placeholder="e.g. Evaluate #19 for root canal; deep caries, lingering pain to cold" onChange={(e) => setReason(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="label">Teeth</span>
            <input className="input" value={teeth} maxLength={80} placeholder="19, 30" onChange={(e) => setTeeth(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="label">Urgency</span>
            <select className="input" value={urgency} onChange={(e) => setUrgency(e.target.value as Urgency)}>
              {Object.entries(URGENCY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="label">Referring dentist</span>
            <select className="input" value={providerId ?? ""} onChange={(e) => setProviderId(Number(e.target.value) || null)}>
              {props.dentists.map((d) => <option key={d.id} value={d.id}>Dr. {d.name}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="label">Sent</span>
            <input type="date" className="input" value={sentOn} max={props.today} onChange={(e) => setSentOn(e.target.value)} />
          </label>
          <div className="col-span-2">
            <div className="label">Sending with it</div>
            <div className="flex flex-wrap gap-x-3 gap-y-1">
              {REFERRAL_ENCLOSURES.map((x) => (
                <label key={x} className="flex items-center gap-1">
                  <input type="checkbox" checked={enclosures.includes(x)} onChange={(e) => setEnclosures((cur) => (e.target.checked ? [...cur, x] : cur.filter((y) => y !== x)))} />
                  {x}
                </label>
              ))}
            </div>
          </div>
        </div>
      )}
      {error && <p className="mt-3 text-danger">{error}</p>}
      {active.length > 0 && (
        <div className="mt-4 flex justify-end gap-2">
          <button className="btn btn-sm" onClick={props.onClose}>Cancel</button>
          <button className="btn btn-primary btn-sm" disabled={pending || !reason.trim() || !contactId} onClick={save}>Create and print letter</button>
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- moving one along

type Step = "scheduled" | "completed" | "declined" | "followup";

export function ReferralStepDialog({ step, r, today, onClose, onDone }: { step: Step; r: ReferralRow; today: string; onClose: () => void; onDone: (msg: string) => void }) {
  const [date, setDate] = useState(step === "scheduled" ? (r.visitOn ?? "") : today);
  const [text, setText] = useState(step === "completed" ? (r.report ?? "") : "");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const title = { scheduled: "Booked with the specialist", completed: "Seen: record the report", declined: "Didn't go / declined", followup: "Log a follow-up" }[step];

  function save() {
    start(async () => {
      const res =
        step === "scheduled"
          ? await setReferralStatus(r.id, { status: "scheduled", visitOn: date || null })
          : step === "completed"
            ? await setReferralStatus(r.id, { status: "completed", completedOn: date, report: text })
            : step === "declined"
              ? await setReferralStatus(r.id, { status: "declined", reason: text })
              : await referralFollowUp(r.id, text);
      if (res.ok) onDone({ scheduled: "Marked booked.", completed: "Marked seen.", declined: "Marked declined.", followup: "Follow-up logged." }[step]);
      else setError(res.error);
    });
  }

  return (
    <Modal title={title} sub={`${r.patientName} → ${r.contactName}`} onClose={onClose}>
      <div className="mt-3 flex flex-col gap-3">
        {(step === "scheduled" || step === "completed") && (
          <label className="flex flex-col gap-1">
            <span className="label">{step === "scheduled" ? "Specialist visit (if known)" : "Seen on"}</span>
            <input type="date" className="input" value={date} max={step === "completed" ? today : undefined} onChange={(e) => setDate(e.target.value)} />
          </label>
        )}
        {step !== "scheduled" && (
          <label className="flex flex-col gap-1">
            <span className="label">{step === "completed" ? "What the specialist found or did" : step === "declined" ? "Why" : "What happened"}</span>
            <textarea
              className="input min-h-16"
              value={text}
              placeholder={step === "completed" ? "e.g. RCT #19 completed; ready for crown" : step === "declined" ? "e.g. Patient chose extraction instead" : "e.g. Called patient, left voicemail"}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
        )}
      </div>
      {error && <p className="mt-3 text-danger">{error}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <button className="btn btn-sm" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary btn-sm" disabled={pending || (step !== "scheduled" && step !== "completed" && !text.trim()) || (step === "completed" && !date)} onClick={save}>Save</button>
      </div>
    </Modal>
  );
}

/** The buttons for an open referral, and the status line. */
export function ReferralStatusCell({ r }: { r: ReferralRow }) {
  return (
    <>
      <div className="font-medium">{REFERRAL_STATUS_LABEL[r.status]}{r.urgency !== "routine" && <span className={`ml-1.5 rounded px-1 text-[10px] font-semibold ${r.urgency === "urgent" ? "bg-danger text-white" : "bg-warn-soft text-warn"}`}>{URGENCY_LABEL[r.urgency]}</span>}</div>
      {r.alert && <div className={`text-[11.5px] ${REF_ALERT_CLASS[r.alert.level]}`}>{r.alert.text}</div>}
      {r.status === "completed" && r.report && <div className="text-[11.5px] text-muted">{r.completedOn ? `${short(r.completedOn)}: ` : ""}{r.report}</div>}
      {r.status === "declined" && r.declinedReason && <div className="text-[11.5px] text-muted">{r.declinedReason}</div>}
      {r.lastFollowUpOn && r.followUpNote && r.status !== "completed" && <div className="text-[11px] text-muted">Last follow-up {short(r.lastFollowUpOn)}: {r.followUpNote}</div>}
    </>
  );
}

export function ReferralButtons({ r, onStep, onReopen }: { r: ReferralRow; onStep: (s: Step) => void; onReopen: () => void }) {
  const open = r.status === "sent" || r.status === "scheduled";
  return (
    <div className="flex flex-wrap justify-end gap-x-2 gap-y-1 text-xs">
      <Link className="text-accent underline" href={`/referrals/${r.id}/letter`}>Letter</Link>
      {open && <button className="text-accent underline" onClick={() => onStep("followup")}>Follow-up</button>}
      {r.status === "sent" && <button className="text-accent underline" onClick={() => onStep("scheduled")}>Booked</button>}
      {open && <button className="text-accent underline" onClick={() => onStep("completed")}>Seen</button>}
      {open && <button className="text-muted underline" onClick={() => onStep("declined")}>Declined</button>}
      {!open && <button className="text-muted underline" onClick={onReopen}>Reopen</button>}
    </div>
  );
}

export const specialtyLabel = (k: string) => SPECIALTIES[k as Specialty] ?? k;
