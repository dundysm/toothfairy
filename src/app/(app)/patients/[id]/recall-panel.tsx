"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { assignRecall, setRecallActive, setRecallDue } from "@/app/recall-actions";
import { LogContactDialog, MessageDialog, type ContactPatient, type MessageTemplate } from "@/components/contact-dialogs";
import { formatDate, minToLabel } from "@/lib/dates";
import { CONTACT_OUTCOMES, daysUntil } from "@/lib/recall";
import type { RecallRow } from "@/server/recall";

export type CommRow = {
  id: number;
  channel: string;
  direction: string;
  purpose: string;
  status: string;
  outcome: string | null;
  toAddress: string | null;
  subject: string | null;
  body: string | null;
  transport: string | null;
  error: string | null;
  respondedAt: string | null;
  createdAt: string;
  byName: string | null;
  ruleName: string | null;
  recallName: string | null;
};

const CHANNEL: Record<string, string> = { sms: "Text", email: "Email", phone: "Call", letter: "Letter", in_person: "In person" };
const PURPOSE: Record<string, string> = { appointment_reminder: "Appointment reminder", recall_reminder: "Recall reminder", confirmation: "Confirmed appointment", manual: "Contact", treatment_followup: "Treatment follow-up", asap_offer: "Earlier-time offer", patient_text: "Patient text", auto_reply: "Automatic reply", statement: "Statement", payment_receipt: "Payment receipt" };

export function RecallPanel(props: {
  patient: ContactPatient;
  recalls: RecallRow[];
  types: { id: number; name: string }[];
  comms: CommRow[];
  templates: MessageTemplate[];
  practice: { name: string; phone: string; timezone: string };
  today: string;
  devOutbox: boolean;
  canEdit: boolean; // put on / take off recall, set due dates
  canContact: boolean; // log calls, send messages, book
}) {
  const { patient, recalls, types, comms, templates, practice, today, canEdit, canContact } = props;
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [editDue, setEditDue] = useState<number | null>(null);
  const [dialog, setDialog] = useState<{ kind: "log" | "message"; recall: RecallRow | null } | null>(null);
  const unassigned = types.filter((t) => !recalls.some((r) => r.recallTypeId === t.id && r.active));
  const [addType, setAddType] = useState<number | "">("");
  const run = (fn: () => Promise<{ ok: boolean; error?: string }>) =>
    start(async () => {
      const r = await fn();
      setError(r.ok ? null : (r.error ?? "Something went wrong"));
    });
  const fmt = (iso: string) => new Date(iso).toLocaleString("en-US", { timeZone: practice.timezone, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  const active = recalls.filter((r) => r.active);
  const inactive = recalls.filter((r) => !r.active);

  return (
    <div className="flex flex-col gap-4">
      <section className="card overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
          <h2 className="text-[13px] font-semibold">Recall</h2>
          <span className="text-xs text-muted">
            {patient.textOk ? "Texts OK" : "No texts"} · {patient.emailOk ? (patient.email ? "email OK" : "no email") : "no email (opted out)"}
          </span>
          <div className="ml-auto flex items-center gap-2">
            {canContact && <button className="btn btn-sm" onClick={() => setDialog({ kind: "log", recall: active[0] ?? null })}>Log call</button>}
            {canContact && <button className="btn btn-sm" onClick={() => setDialog({ kind: "message", recall: active[0] ?? null })}>Message</button>}
            {canEdit && unassigned.length > 0 && (
              <>
                <select className="input w-48 py-1" value={addType} onChange={(e) => setAddType(e.target.value ? Number(e.target.value) : "")} aria-label="Recall to add">
                  <option value="">Add a recall…</option>
                  {unassigned.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
                <button className="btn btn-sm" disabled={!addType || pending} onClick={() => addType && run(async () => { const r = await assignRecall(patient.id, addType); if (r.ok) setAddType(""); return r; })}>Add</button>
              </>
            )}
          </div>
        </div>
        <table className="table">
          <thead>
            <tr><th>Recall</th><th>Last done</th><th>Due</th><th>Booked</th><th /></tr>
          </thead>
          <tbody>
            {active.map((r) => {
              const d = daysUntil(today, r.due);
              return (
                <tr key={r.id}>
                  <td>
                    <div className="font-medium">{r.typeName}</div>
                    <div className="text-[11px] text-muted">every {r.intervalMonths} months{r.note ? ` · ${r.note}` : ""}</div>
                  </td>
                  <td>{formatDate(r.lastDone)}</td>
                  <td>
                    {editDue === r.id ? (
                      <DueForm
                        row={r}
                        pending={pending}
                        onCancel={() => setEditDue(null)}
                        onSave={(due, note) => run(async () => { const res = await setRecallDue(r.id, due, note); if (res.ok) setEditDue(null); return res; })}
                      />
                    ) : (
                      <>
                        <span className={d < 0 ? "font-medium text-danger" : d <= 14 ? "font-medium text-warn" : ""}>{formatDate(r.due)}</span>
                        <div className="text-[11px] text-muted">
                          {d < 0 ? `${-d} days overdue` : d === 0 ? "today" : `in ${d} days`}
                          {r.dueSource === "override" ? " · set by hand" : r.dueSource === "assigned" ? " · never done here" : ""}
                        </div>
                      </>
                    )}
                  </td>
                  <td className="text-[12px]">
                    {r.bookedDate ? <Link className="text-accent hover:underline" href={`/schedule?date=${r.bookedDate}`}>{formatDate(r.bookedDate)} {minToLabel(r.bookedStart ?? 0)}</Link> : <span className="text-muted">—</span>}
                  </td>
                  <td className="text-right whitespace-nowrap">
                    <div className="flex justify-end gap-1">
                      {canContact && !r.bookedId && <Link className="btn btn-sm" href={`/schedule?date=${r.due > today ? r.due : today}&book=${patient.id}&recall=${r.recallTypeId}`}>Book</Link>}
                      {canEdit && editDue !== r.id && <button className="btn btn-sm" onClick={() => setEditDue(r.id)}>Change due</button>}
                      {canEdit && (
                        <button
                          className="btn btn-sm"
                          disabled={pending}
                          onClick={() => {
                            const why = window.prompt(`Take ${patient.firstName} off ${r.typeName}? Reason (optional):`, "");
                            if (why !== null) run(() => setRecallActive(r.id, false, why));
                          }}
                        >
                          Take off
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
            {!active.length && <tr><td colSpan={5} className="py-5 text-center text-muted">Not on any recall. Completing a cleaning puts them on one automatically.</td></tr>}
            {inactive.map((r) => (
              <tr key={r.id} className="text-muted">
                <td>{r.typeName}<div className="text-[11px]">{r.inactiveReason ?? "Off"}</div></td>
                <td>{formatDate(r.lastDone)}</td>
                <td colSpan={2} className="text-[12px]">not on this recall</td>
                <td className="text-right">{canEdit && <button className="btn btn-sm" disabled={pending} onClick={() => run(() => setRecallActive(r.id, true))}>Put back</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {error && <p className="border-t border-line px-4 py-2 text-[13px] text-danger">{error}</p>}
      </section>

      <section className="card overflow-hidden">
        <h2 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Contact log</h2>
        <ul className="divide-y divide-line">
          {comms.map((c) => (
            <li key={c.id} className="flex gap-3 px-4 py-2 text-[13px]">
              <div className="w-36 shrink-0 text-[12px] text-muted">{fmt(c.createdAt)}</div>
              <div className="min-w-0 flex-1">
                <div>
                  <span className="font-medium">{c.direction === "in" ? "← " : ""}{CHANNEL[c.channel]}</span> · {PURPOSE[c.purpose]}
                  {c.recallName ? ` (${c.recallName})` : ""}
                  {c.outcome && <> · {CONTACT_OUTCOMES[c.outcome as keyof typeof CONTACT_OUTCOMES] ?? c.outcome}</>}
                  <span className="text-muted">{c.ruleName ? ` · automatic: ${c.ruleName}` : c.byName ? ` · ${c.byName}` : ""}</span>
                </div>
                {c.subject && <div className="text-[12px] font-medium">{c.subject}</div>}
                {c.channel === "email" && c.direction === "out" && c.body && <Link className="text-[11px] text-accent underline" href={`/messages/email/${c.id}`}>View the email</Link>}
                {c.body && <p className="text-[12px] whitespace-pre-wrap text-muted">{c.body}</p>}
              </div>
              <div className="shrink-0 text-right text-[11px]">
                {c.status === "sent" && (c.transport === "dev-outbox" ? <span className="chip bg-warn-soft text-warn">Dev outbox</span> : <span className="chip bg-accent-soft text-accent">Sent</span>)}
{c.status === "delivered" && <span className="chip bg-accent-soft text-accent">Delivered</span>}
{c.status === "received" && <span className="chip bg-slate-100 text-slate-700">Received</span>}
                {c.status === "failed" && <span className="chip bg-danger-soft text-danger" title={c.error ?? ""}>Failed</span>}
                {c.respondedAt && <div className="mt-0.5 text-accent">confirmed</div>}
              </div>
            </li>
          ))}
          {!comms.length && <li className="px-4 py-5 text-center text-[13px] text-muted">No messages or calls yet.</li>}
        </ul>
      </section>

      {dialog?.kind === "log" && (
        <LogContactDialog patient={patient} recall={dialog.recall ? { typeId: dialog.recall.recallTypeId, typeName: dialog.recall.typeName } : null} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === "message" && (
        <MessageDialog
          patient={patient}
          recall={dialog.recall ? { typeId: dialog.recall.recallTypeId, typeName: dialog.recall.typeName, due: dialog.recall.due } : null}
          templates={dialog.recall ? templates : []}
          practice={practice}
          devOutbox={props.devOutbox}
          today={today}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

function DueForm({ row, pending, onSave, onCancel }: { row: RecallRow; pending: boolean; onSave: (due: string | null, note: string | null) => void; onCancel: () => void }) {
  const [due, setDue] = useState(row.dueOverride ?? row.due);
  const [note, setNote] = useState(row.note ?? "");
  return (
    <div className="flex flex-col gap-1">
      <input type="date" className="input w-40 py-1" value={due} onChange={(e) => setDue(e.target.value)} aria-label="Due date" />
      <input className="input w-56 py-1" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why (e.g. asked to wait)" aria-label="Note" />
      <div className="flex gap-1">
        <button className="btn btn-primary btn-sm" disabled={pending || !due} onClick={() => onSave(due, note || null)}>Save</button>
        {row.dueOverride && <button className="btn btn-sm" disabled={pending} onClick={() => onSave(null, note || null)} title="Go back to the date from their visit history">Use history</button>}
        <button className="btn btn-sm" onClick={onCancel}>Cancel</button>
      </div>
      <p className="max-w-56 text-[11px] text-muted">Holds until their next qualifying visit, then the normal interval takes over.</p>
    </div>
  );
}
