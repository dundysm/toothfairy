"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { completeChartEntries } from "@/app/actions";
import { plannedTreatment, setAsap, setVisitTreatment } from "@/app/followup-actions";
import type { PlannedItem } from "@/db/followup";
import { prefsLabel, reasonFor, type AsapPrefs } from "@/lib/asap";
import { DAY_NAMES } from "@/lib/availability";
import { formatDate, minToLabel } from "@/lib/dates";
import { money } from "@/lib/money";

export type VisitProc = { id: number; appointmentId: number | null; providerId: number | null; status: string; code: string; abbr: string; tooth: string | null; surfaces: string | null; area: string | null; feeCents: number };

const TIMES: number[] = [];
for (let m = 7 * 60; m <= 20 * 60; m += 30) TIMES.push(m);

// ---------------------------------------------------------------- planned treatment checklist

const labNote = (l: NonNullable<PlannedItem["lab"]>) =>
  l.status === "received" ? "lab: back" : l.status === "sent" ? `lab: due ${l.dueOn ? formatDate(l.dueOn, { month: "short", day: "numeric", year: undefined }) : "?"}` : "lab: not sent";

/** Picked procedures whose lab work won't be in the office by this date. */
export function labNotBack(items: PlannedItem[], date: string): string | null {
  const late = items.filter((i) => i.lab && i.lab.status !== "received" && (i.lab.status === "created" || !i.lab.dueOn || i.lab.dueOn >= date));
  if (!late.length) return null;
  return late
    .map((i) => `${reasonFor([i])} ${i.lab!.status === "created" ? "hasn't gone to the lab yet" : i.lab!.dueOn ? (i.lab!.dueOn === date ? "is due back from the lab that same day" : `isn't due back from the lab until ${formatDate(i.lab!.dueOn, { weekday: "short", month: "short", day: "numeric", year: undefined })}`) : "is at the lab with no due date"}`)
    .join("; ");
}

/** Pick planned procedures for a visit. Ones booked on another visit are shown but can't be picked. */
export function PlannedChecklist({ items, selected, onChange, appointmentId }: { items: PlannedItem[]; selected: number[]; onChange: (ids: number[]) => void; appointmentId?: number | null }) {
  if (!items.length) return <p className="text-[12px] text-muted">No planned treatment.</p>;
  const phases = [...new Set(items.map((i) => i.phase))];
  return (
    <ul className="max-h-48 space-y-0.5 overflow-auto text-[12.5px]">
      {items.map((i, n) => {
        const elsewhere = i.scheduledApptId != null && i.scheduledApptId !== appointmentId;
        const showPhase = phases.length > 1 && (n === 0 || items[n - 1].phase !== i.phase);
        return (
          <li key={i.id}>
            {showPhase && <div className="mt-1 text-[10.5px] font-semibold tracking-wide text-muted uppercase">Phase {i.phase}</div>}
            <label className={`flex items-center gap-2 ${elsewhere ? "text-muted" : ""}`}>
              <input type="checkbox" disabled={elsewhere} checked={selected.includes(i.id)} onChange={(e) => onChange(e.target.checked ? [...selected, i.id] : selected.filter((x) => x !== i.id))} />
              <span className="min-w-0 flex-1 truncate">
                {reasonFor([i])} <span className="text-muted">· {i.code}</span>
              </span>
              {i.lab && <span className={i.lab.status === "received" ? "text-accent" : "text-muted"} title={`Lab case #${i.lab.id}`}>{labNote(i.lab)}</span>}
              <span className="text-muted">{elsewhere ? `booked ${formatDate(i.scheduledDate, { month: "short", day: "numeric", year: undefined })}` : `${i.minutes} min · ${money(i.feeCents)}`}</span>
            </label>
          </li>
        );
      })}
    </ul>
  );
}

// ---------------------------------------------------------------- treatment on this visit

export function VisitTreatment({ appt, procs, canEdit, canChart, today, onError }: { appt: { id: number; patientId: number; date: string; status: string }; procs: VisitProc[]; canEdit: boolean; canChart: boolean; today: string; onError: (e: string | null) => void }) {
  const [editing, setEditing] = useState<PlannedItem[] | null>(null);
  const [sel, setSel] = useState<number[]>([]);
  const [pending, start] = useTransition();
  const planned = procs.filter((p) => p.status === "planned");
  const live = !["cancelled", "broken"].includes(appt.status);

  function edit() {
    start(async () => {
      const items = await plannedTreatment(appt.patientId);
      setEditing(items);
      setSel(items.filter((i) => i.scheduledApptId === appt.id).map((i) => i.id));
    });
  }
  function save() {
    start(async () => {
      const r = await setVisitTreatment(appt.id, sel);
      onError(r.ok ? null : r.error);
      if (r.ok) setEditing(null);
    });
  }
  function done() {
    const total = planned.reduce((t, p) => t + p.feeCents, 0);
    if (!window.confirm(`Mark ${planned.length} procedure${planned.length === 1 ? "" : "s"} done and post ${money(total)} to the ledger?`)) return;
    start(async () => {
      const r = await completeChartEntries(planned.map((p) => p.id));
      onError(r.ok ? null : r.error);
    });
  }

  return (
    <div className="mt-4">
      <div className="label flex items-center">
        <span>Treatment</span>
        {canEdit && live && !editing && <button className="ml-auto text-[11px] font-normal text-accent normal-case underline" disabled={pending} onClick={edit}>{procs.length ? "change" : "add planned treatment"}</button>}
      </div>
      {editing ? (
        <div className="rounded-md border border-line p-2">
          <PlannedChecklist items={editing} selected={sel} onChange={setSel} appointmentId={appt.id} />
          <div className="mt-2 flex gap-2">
            <button className="btn btn-primary btn-sm" disabled={pending} onClick={save}>Save</button>
            <button className="btn btn-sm" onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </div>
      ) : procs.length ? (
        <>
          <ul className="space-y-0.5 text-[12.5px]">
            {procs.map((p) => (
              <li key={p.id} className="flex gap-2">
                <span className={p.status === "completed" ? "text-accent" : "text-muted"}>{p.status === "completed" ? "✓" : "○"}</span>
                <span className="flex-1">{reasonFor([p])} <span className="text-muted">· {p.code}</span></span>
                <span className="text-muted">{money(p.feeCents)}</span>
              </li>
            ))}
          </ul>
          {canChart && planned.length > 0 && appt.date <= today && live && (
            <button className="btn btn-sm mt-2" disabled={pending} onClick={done}>Mark {planned.length === procs.length ? "all" : "remaining"} done</button>
          )}
        </>
      ) : (
        <p className="text-[12px] text-muted">None attached.</p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- ASAP

export function AsapSection({ appt, canEdit, onError, onFindEarlier }: { appt: { id: number; status: string; asap: boolean; asapPrefs: AsapPrefs | null; asapNote: string | null }; canEdit: boolean; onError: (e: string | null) => void; onFindEarlier?: () => void }) {
  const [form, setForm] = useState<{ days: number[]; fromMin: number | null; toMin: number | null; note: string } | null>(null);
  const [pending, start] = useTransition();
  if (!["scheduled", "confirmed"].includes(appt.status) && !appt.asap) return null;

  const open = () => setForm({ days: appt.asapPrefs?.days ?? [], fromMin: appt.asapPrefs?.fromMin ?? null, toMin: appt.asapPrefs?.toMin ?? null, note: appt.asapNote ?? "" });
  const save = (on: boolean) =>
    start(async () => {
      const r = await setAsap(appt.id, on, on && form ? { days: form.days, fromMin: form.fromMin, toMin: form.toMin } : null, on ? (form?.note ?? null) : null);
      onError(r.ok ? null : r.error);
      if (r.ok) setForm(null);
    });

  return (
    <div className={`mt-4 rounded-md border p-2.5 text-[12.5px] ${appt.asap ? "border-accent/30 bg-accent-soft/40" : "border-line"}`}>
      {form ? (
        <>
          <div className="font-semibold">Would take an earlier time</div>
          <div className="mt-2 text-[11px] text-muted">Days they can come (none = any)</div>
          <div className="mt-1 flex flex-wrap gap-1">
            {[1, 2, 3, 4, 5, 6].map((d) => (
              <button key={d} type="button" className={`rounded border px-1.5 py-0.5 text-[11px] ${form.days.includes(d) ? "border-accent bg-accent text-white" : "border-line"}`} aria-pressed={form.days.includes(d)} onClick={() => setForm((f) => f && { ...f, days: f.days.includes(d) ? f.days.filter((x) => x !== d) : [...f.days, d] })}>
                {DAY_NAMES[d].slice(0, 3)}
              </button>
            ))}
          </div>
          <div className="mt-2 flex items-center gap-1.5">
            <select className="input py-0.5 text-[12px]" value={form.fromMin ?? ""} onChange={(e) => { const v = e.target.value ? Number(e.target.value) : null; setForm((f) => f && { ...f, fromMin: v }); }} aria-label="Earliest">
              <option value="">Any start</option>
              {TIMES.map((m) => <option key={m} value={m}>from {minToLabel(m)}</option>)}
            </select>
            <select className="input py-0.5 text-[12px]" value={form.toMin ?? ""} onChange={(e) => { const v = e.target.value ? Number(e.target.value) : null; setForm((f) => f && { ...f, toMin: v }); }} aria-label="Latest">
              <option value="">Any end</option>
              {TIMES.map((m) => <option key={m} value={m}>until {minToLabel(m)}</option>)}
            </select>
          </div>
          <input className="input mt-2 py-1 text-[12px]" placeholder="Note, e.g. needs 2 hours' notice" value={form.note} maxLength={300} onChange={(e) => { const v = e.target.value; setForm((f) => f && { ...f, note: v }); }} />
          <div className="mt-2 flex gap-2">
            <button className="btn btn-primary btn-sm" disabled={pending} onClick={() => save(true)}>{appt.asap ? "Save" : "Add to ASAP list"}</button>
            <button className="btn btn-sm" onClick={() => setForm(null)}>Cancel</button>
          </div>
        </>
      ) : appt.asap ? (
        <>
          <div className="flex items-center gap-1.5 font-semibold text-accent">On the ASAP list</div>
          <div className="text-muted">Can come: {prefsLabel(appt.asapPrefs, minToLabel)}{appt.asapNote ? ` · “${appt.asapNote}”` : ""}</div>
          {canEdit && (
            <div className="mt-1.5 flex flex-wrap gap-2 text-[11.5px]">
              {onFindEarlier && <button className="text-accent underline" onClick={onFindEarlier}>Find an earlier time</button>}
              <button className="text-accent underline" onClick={open}>Edit</button>
              <button className="text-muted underline" disabled={pending} onClick={() => save(false)}>Take off the list</button>
            </div>
          )}
        </>
      ) : (
        canEdit && (
          <button className="text-[12px] text-accent underline" onClick={open}>
            Patient wants an earlier time? Add to the ASAP list
          </button>
        )
      )}
    </div>
  );
}

// ---------------------------------------------------------------- lab cases

export type VisitLabCase = { id: number; status: string; description: string; labName: string; dueOn: string | null; alert: { level: "danger" | "warn" | "ok" | "info"; text: string } | null };

/** The little LAB tag on an appointment: red if a case won't be back in time, green once it's in the office. */
export function LabBadge({ cases, small }: { cases: VisitLabCase[] | undefined; small?: boolean }) {
  if (!cases?.length) return null;
  const bad = cases.some((c) => c.alert?.level === "danger");
  const warn = cases.some((c) => c.alert?.level === "warn");
  const ready = cases.every((c) => c.status === "received" || c.status === "seated");
  const cls = bad ? "bg-danger text-white" : warn ? "bg-warn text-white" : ready ? "bg-accent-soft text-accent" : "bg-line text-ink";
  const title = cases.map((c) => `${c.description} (${c.labName}): ${c.alert?.text ?? c.status}`).join("\n");
  return <span className={`shrink-0 rounded font-semibold ${small ? "px-0.5 text-[8.5px]" : "px-1 text-[9px]"} ${cls}`} title={title}>LAB</span>;
}

const LAB_LABEL: Record<string, string> = { created: "Not sent", sent: "At the lab", received: "Back in office", seated: "Seated", cancelled: "Cancelled" };
const LAB_ALERT_CLS = { danger: "text-danger", warn: "text-warn", ok: "text-accent", info: "text-muted" } as const;

export function LabSection({ cases, patientId, canEdit }: { cases: VisitLabCase[] | undefined; patientId: number; canEdit: boolean }) {
  if (!cases?.length) {
    return canEdit ? (
      <div className="mt-3 text-[12px]">
        <Link className="text-accent underline" href={`/patients/${patientId}?tab=lab`}>Lab case for this visit?</Link>
      </div>
    ) : null;
  }
  return (
    <div className="mt-4">
      <div className="label">Lab</div>
      <ul className="space-y-1.5 text-[12.5px]">
        {cases.map((c) => (
          <li key={c.id} className="rounded-md border border-line px-2 py-1.5">
            <div className="flex gap-2">
              <Link className="flex-1 font-medium hover:underline" href={`/lab-cases/${c.id}`}>{c.description}</Link>
              <span className="text-muted">{LAB_LABEL[c.status] ?? c.status}</span>
            </div>
            <div className="text-[11.5px] text-muted">{c.labName}</div>
            {c.alert && <div className={`text-[11.5px] ${LAB_ALERT_CLS[c.alert.level]}`}>{c.alert.text}</div>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Hygiene visits: whether the next one is booked, so the desk can book it before the patient leaves. */
export function NextHygiene({ info, appt, canEdit }: { info: { next: { date: string; startMin: number | null } | null; book: { recallTypeId: number; date: string } | null }; appt: { patientId: number; status: string }; canEdit: boolean }) {
  const here = appt.status === "arrived" || appt.status === "seated" || appt.status === "complete";
  if (info.next) {
    return (
      <div className="mt-3 text-[12px] text-muted">
        Next hygiene visit: <span className="font-medium text-ink">{formatDate(info.next.date)}{info.next.startMin != null ? ` ${minToLabel(info.next.startMin)}` : ""}</span>
      </div>
    );
  }
  return (
    <div className={`mt-3 flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5 text-[12px] ${here ? "border-warn/30 bg-warn-soft text-warn" : "border-line text-muted"}`}>
      <span>
        <strong>Next hygiene visit not booked.</strong>
        {here ? " Book it before they leave." : ""}
      </span>
      {canEdit && info.book && (
        <Link className="btn btn-sm ml-auto" href={`/schedule?date=${info.book.date}&book=${appt.patientId}&recall=${info.book.recallTypeId}`}>
          Book next visit
        </Link>
      )}
    </div>
  );
}
