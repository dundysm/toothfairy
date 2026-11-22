"use client";

import { useEffect, useState, useTransition } from "react";
import { logContact, sendPatientMessage } from "@/app/recall-actions";
import { addDays, formatDate } from "@/lib/dates";
import { CONTACT_OUTCOMES, renderTemplate, smsSegments, toE164, type TemplateVars } from "@/lib/recall";

export type ContactPatient = {
  id: number;
  name: string;
  firstName: string; // preferred or first
  phone: string | null;
  email: string | null;
  textOk: boolean;
  emailOk: boolean;
};

/** What a contact is about, when it isn't a recall: following up planned treatment, or offering an earlier time. */
export type ContactAbout = { topic: "treatment" | "asap"; label: string; appointmentId?: number | null; vars?: TemplateVars };

export type MessageTemplate = { id: number; name: string; smsBody: string; emailSubject: string; emailBody: string; leadDays?: number | null };

/** The recall template that fits where the patient is now: the latest one whose send date has passed (overdue notice for overdue patients). */
function bestTemplate(templates: MessageTemplate[], due: string | undefined, today: string | undefined) {
  if (!due || !today) return templates[0];
  const passed = templates.filter((t) => t.leadDays != null && addDays(due, -t.leadDays) <= today).sort((a, b) => a.leadDays! - b.leadDays!);
  return passed[0] ?? templates[0];
}

function Shell({ title, sub, onClose, children }: { title: string; sub?: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 pt-20" onMouseDown={onClose}>
      <div onMouseDown={(e) => e.stopPropagation()} className="card w-[480px] p-5 shadow-xl">
        <h2 className="text-[15px] font-semibold">{title}</h2>
        {sub && <p className="text-xs text-muted">{sub}</p>}
        {children}
      </div>
    </div>
  );
}

/** Record a call (or letter, or a word at the desk) that happened outside Toothfairy. */
export function LogContactDialog(props: { patient: ContactPatient; recall: { typeId: number; typeName: string } | null; about?: ContactAbout; onClose: () => void; onDone?: () => void }) {
  const { patient, recall, about, onClose } = props;
  const [channel, setChannel] = useState<"phone" | "sms" | "email" | "letter" | "in_person">("phone");
  const [outcome, setOutcome] = useState<keyof typeof CONTACT_OUTCOMES>("left_message");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <Shell title={`Log contact · ${patient.name}`} sub={recall ? `About: ${recall.typeName}` : about ? `About: ${about.label}` : undefined} onClose={onClose}>
      <div className="mt-4 grid grid-cols-[110px_1fr] items-center gap-3 text-[13px]">
        <label className="text-muted" htmlFor="lc-ch">How</label>
        <select id="lc-ch" className="input" value={channel} onChange={(e) => setChannel(e.target.value as typeof channel)}>
          <option value="phone">Phone call{patient.phone ? ` · ${patient.phone}` : ""}</option>
          <option value="sms">Text from another phone</option>
          <option value="email">Email from another account</option>
          <option value="letter">Letter / postcard</option>
          <option value="in_person">In person</option>
        </select>
        <span className="self-start pt-1 text-muted">Outcome</span>
        <div className="flex flex-col gap-1">
          {Object.entries(CONTACT_OUTCOMES).map(([k, label]) => (
            <label key={k} className="flex items-center gap-2">
              <input type="radio" name="lc-outcome" checked={outcome === k} onChange={() => setOutcome(k as keyof typeof CONTACT_OUTCOMES)} />
              {label}
            </label>
          ))}
        </div>
        <label className="self-start pt-1 text-muted" htmlFor="lc-note">Note</label>
        <textarea id="lc-note" className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Call back after 5 PM" />
      </div>
      {error && <p className="mt-3 text-[13px] text-danger">{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button
          className="btn btn-primary"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const r = await logContact({ patientId: patient.id, recallTypeId: recall?.typeId ?? null, channel, outcome, note: note || null, topic: about?.topic, appointmentId: about?.appointmentId ?? null });
              if (r.ok) {
                props.onDone?.();
                onClose();
              } else setError(r.error);
            })
          }
        >
          {pending ? "Saving…" : "Save"}
        </button>
      </div>
    </Shell>
  );
}

/** Send one text or email, typed or started from a template. */
export function MessageDialog(props: {
  patient: ContactPatient;
  recall: { typeId: number; typeName: string; due: string } | null;
  about?: ContactAbout;
  templates: MessageTemplate[];
  practice: { name: string; phone: string };
  devOutbox: boolean;
  today?: string;
  onClose: () => void;
  onDone?: () => void;
}) {
  const { patient, recall, about, templates, practice, onClose } = props;
  const initial = bestTemplate(templates, recall?.due, props.today);
  const smsTo = patient.textOk ? toE164(patient.phone) : null;
  const emailTo = patient.emailOk ? patient.email : null;
  const [channel, setChannel] = useState<"sms" | "email">(smsTo ? "sms" : "email");
  const vars: TemplateVars = {
    first_name: patient.firstName,
    patient: patient.name,
    practice: practice.name,
    practice_phone: practice.phone,
    recall: recall?.typeName.toLowerCase(),
    due_date: recall ? formatDate(recall.due, { year: undefined }) : undefined,
    ...about?.vars,
  };
  const fill = (t: MessageTemplate | undefined, ch: "sms" | "email") =>
    t ? { subject: renderTemplate(t.emailSubject, vars), body: renderTemplate(ch === "sms" ? t.smsBody : t.emailBody, vars) } : { subject: practice.name, body: "" };
  const [tplId, setTplId] = useState<number | "">(initial?.id ?? "");
  const [subject, setSubject] = useState(fill(initial, channel).subject);
  const [body, setBody] = useState(fill(initial, channel).body);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function choose(nextTpl: number | "", nextCh: "sms" | "email") {
    const f = fill(templates.find((t) => t.id === nextTpl), nextCh);
    setSubject(f.subject);
    setBody(f.body);
  }

  const seg = smsSegments(body);
  const none = !smsTo && !emailTo;
  return (
    <Shell title={`Message · ${patient.name}`} sub={recall ? `About: ${recall.typeName}, due ${formatDate(recall.due)}` : about ? `About: ${about.label}` : undefined} onClose={onClose}>
      {none ? (
        <p className="mt-4 rounded-md bg-warn-soft px-3 py-2 text-[13px] text-warn">
          No way to message this patient: {!patient.textOk ? "they haven't agreed to texts" : "no mobile number"}, and {patient.emailOk ? "no email on file" : "they opted out of email"}. Call instead, or update Patient info.
        </p>
      ) : (
        <>
          <div className="mt-4 grid grid-cols-[90px_1fr] items-center gap-3 text-[13px]">
            <span className="text-muted">Send by</span>
            <div className="flex gap-3">
              <label className={`flex items-center gap-1.5 ${smsTo ? "" : "text-muted"}`}>
                <input type="radio" disabled={!smsTo} checked={channel === "sms"} onChange={() => { setChannel("sms"); choose(tplId, "sms"); }} />
                Text {smsTo ? `· ${patient.phone}` : !patient.textOk ? "(no consent)" : "(no mobile)"}
              </label>
              <label className={`flex items-center gap-1.5 ${emailTo ? "" : "text-muted"}`}>
                <input type="radio" disabled={!emailTo} checked={channel === "email"} onChange={() => { setChannel("email"); choose(tplId, "email"); }} />
                Email {emailTo ? "" : patient.emailOk ? "(none)" : "(opted out)"}
              </label>
            </div>
            {templates.length > 0 && (
              <>
                <label className="text-muted" htmlFor="md-tpl">Start from</label>
                <select id="md-tpl" className="input" value={tplId} onChange={(e) => { const v = e.target.value ? Number(e.target.value) : ""; setTplId(v); choose(v, channel); }}>
                  {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  <option value="">Blank</option>
                </select>
              </>
            )}
            {channel === "email" && (
              <>
                <label className="text-muted" htmlFor="md-subj">Subject</label>
                <input id="md-subj" className="input" value={subject} onChange={(e) => setSubject(e.target.value)} />
              </>
            )}
          </div>
          <textarea className="input mt-3" rows={channel === "sms" ? 4 : 8} value={body} onChange={(e) => setBody(e.target.value)} aria-label="Message" />
          {channel === "sms" && (
            <p className="mt-1 text-right text-[11px] text-muted">
              {seg.length} characters · {seg.segments} text{seg.segments === 1 ? "" : "s"}{seg.unicode ? " (emoji/special characters shorten each text)" : ""}
            </p>
          )}
          {props.devOutbox && <p className="mt-2 text-[11px] text-muted">Development: messages are kept in the dev outbox and not delivered.</p>}
        </>
      )}
      {error && <p className="mt-3 text-[13px] text-danger">{error}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <button className="btn" onClick={onClose}>Cancel</button>
        {!none && (
          <button
            className="btn btn-primary"
            disabled={pending || !body.trim()}
            onClick={() =>
              start(async () => {
                const r = await sendPatientMessage({ patientId: patient.id, recallTypeId: recall?.typeId ?? null, channel, subject, body, topic: about?.topic, appointmentId: about?.appointmentId ?? null });
                if (r.ok) {
                  props.onDone?.();
                  onClose();
                } else setError(r.error);
              })
            }
          >
            {pending ? "Sending…" : channel === "sms" ? "Send text" : "Send email"}
          </button>
        )}
      </div>
    </Shell>
  );
}
