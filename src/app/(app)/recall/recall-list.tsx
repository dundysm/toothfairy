"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { sendRecallBatch } from "@/app/recall-actions";
import { LogContactDialog, MessageDialog, type ContactPatient } from "@/components/contact-dialogs";
import { ageFrom, formatDate, minToLabel } from "@/lib/dates";
import { CONTACT_OUTCOMES, daysUntil } from "@/lib/recall";
import type { RecallListRow as RecallRow } from "@/server/recall";
import { CsvButton } from "@/components/csv-button";

type Rule = { id: number; name: string; channel: string; smsBody: string; emailSubject: string; emailBody: string; active: boolean; leadDays: number | null };

export function RecallList(props: {
  rows: RecallRow[];
  today: string;
  filters: { range: string; from: string; to: string; typeId: number | null; providerId: number | null; show: string };
  types: { id: number; name: string }[];
  providers: { id: number; abbr: string; name: string }[];
  rules: Rule[];
  practice: { name: string; phone: string };
  devOutbox: boolean;
  canEdit: boolean;
}) {
  const { rows, today, filters, types, providers, rules, practice, canEdit } = props;
  const router = useRouter();
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [dialog, setDialog] = useState<{ kind: "log" | "message"; row: RecallRow } | null>(null);
  const [batchRule, setBatchRule] = useState<number>(rules.find((r) => r.active)?.id ?? rules[0]?.id ?? 0);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  const setFilter = (patch: Record<string, string | null>) => {
    const q = new URLSearchParams();
    const cur: Record<string, string | null> = {
      range: filters.range,
      from: filters.range === "custom" ? filters.from : null,
      to: filters.range === "custom" ? filters.to : null,
      type: filters.typeId ? String(filters.typeId) : null,
      prov: filters.providerId ? String(filters.providerId) : null,
      show: filters.show === "unscheduled" ? null : filters.show,
      ...patch,
    };
    for (const [k, v] of Object.entries(cur)) if (v) q.set(k, v);
    router.push(`/recall?${q.toString()}`);
  };

  const overdue = rows.filter((r) => r.due < today).length;
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const toggle = (id: number) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const asPatient = (r: RecallRow): ContactPatient => ({
    id: r.patientId,
    name: `${r.firstName} ${r.lastName}`,
    firstName: r.preferredName ?? r.firstName,
    phone: r.phone ?? r.guarantorPhone,
    email: r.email ?? r.guarantorEmail,
    textOk: r.textOk,
    emailOk: r.emailOk,
  });

  function sendBatch() {
    start(async () => {
      const r = await sendRecallBatch([...selected], batchRule);
      setNotice(r.ok ? { ok: true, text: r.message ?? "Sent." } : { ok: false, text: r.error });
      if (r.ok) setSelected(new Set());
    });
  }

  return (
    <div className="flex flex-col gap-3 p-6">
      {/* filters */}
      <div className="card flex flex-wrap items-end gap-3 p-3 print:hidden">
        <div>
          <label className="label" htmlFor="f-range">Due</label>
          <select id="f-range" className="input w-44" value={filters.range} onChange={(e) => setFilter({ range: e.target.value, from: null, to: null })}>
            <option value="overdue">Overdue only</option>
            <option value="30">Overdue + next 30 days</option>
            <option value="60">Overdue + next 60 days</option>
            <option value="90">Overdue + next 90 days</option>
            <option value="custom">Date range…</option>
          </select>
        </div>
        {filters.range === "custom" && (
          <>
            <div>
              <label className="label" htmlFor="f-from">From</label>
              <input id="f-from" type="date" className="input w-36" defaultValue={filters.from} onChange={(e) => e.target.value && setFilter({ from: e.target.value, to: filters.to })} />
            </div>
            <div>
              <label className="label" htmlFor="f-to">To</label>
              <input id="f-to" type="date" className="input w-36" defaultValue={filters.to} onChange={(e) => e.target.value && setFilter({ from: filters.from, to: e.target.value })} />
            </div>
          </>
        )}
        <div>
          <label className="label" htmlFor="f-type">Recall</label>
          <select id="f-type" className="input w-48" value={filters.typeId ?? ""} onChange={(e) => setFilter({ type: e.target.value || null })}>
            <option value="">All types</option>
            {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="f-prov">Patient&apos;s provider</label>
          <select id="f-prov" className="input w-40" value={filters.providerId ?? ""} onChange={(e) => setFilter({ prov: e.target.value || null })}>
            <option value="">Anyone</option>
            {providers.map((p) => <option key={p.id} value={p.id}>{p.abbr} · {p.name}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="f-show">Show</label>
          <select id="f-show" className="input w-40" value={filters.show} onChange={(e) => setFilter({ show: e.target.value === "unscheduled" ? null : e.target.value })}>
            <option value="unscheduled">Not booked yet</option>
            <option value="scheduled">Already booked</option>
            <option value="all">Everyone</option>
          </select>
        </div>
        <div className="ml-auto flex items-center gap-2 text-[13px]">
          <span className="text-muted">{rows.length} patient{rows.length === 1 ? "" : "s"}{overdue ? <> · <span className="font-medium text-danger">{overdue} overdue</span></> : null}</span>
          <button className="btn btn-sm" onClick={() => window.print()}>Print call list</button>
          <CsvButton
            className="btn btn-sm"
            name="Recall list"
            today={today}
            header={["Chart #", "Patient", "Birth date", "Phone", "Email", "Texts OK", "Recall", "Also due", "Due", "Days overdue", "Last done", "Booked for", "Next appointment", "Last contact", "Last outcome", "Tries in 90 days", "Note"]}
            rows={() =>
              rows.map((r) => [
                r.chartNo,
                `${r.lastName}, ${r.firstName}`,
                r.birthDate,
                r.phone ?? r.guarantorPhone,
                r.email ?? r.guarantorEmail,
                r.textOk ? "Yes" : "No",
                r.typeName,
                r.alsoDue.join("; "),
                r.due,
                Math.max(0, -daysUntil(today, r.due)),
                r.lastDone,
                r.bookedDate,
                r.nextApptDate,
                r.lastContactAt ? new Date(r.lastContactAt).toISOString().slice(0, 10) : null,
                r.lastContactOutcome ? (CONTACT_OUTCOMES[r.lastContactOutcome as keyof typeof CONTACT_OUTCOMES] ?? r.lastContactOutcome) : null,
                r.attempts90,
                r.note,
              ])
            }
          />
        </div>
      </div>

      {/* bulk */}
      {canEdit && selected.size > 0 && (
        <div className="card flex flex-wrap items-center gap-2 border-accent/40 bg-accent-soft/40 px-3 py-2 text-[13px] print:hidden">
          <span className="font-medium">{selected.size} selected</span>
          <span className="text-muted">Send</span>
          <select className="input w-56 py-1" value={batchRule} onChange={(e) => setBatchRule(Number(e.target.value))} aria-label="Message to send">
            {rules.map((r) => <option key={r.id} value={r.id}>{r.name}{r.active ? "" : " (automatic sending off)"}</option>)}
          </select>
          <span className="text-xs text-muted">by each patient&apos;s preferred way (text or email)</span>
          <button className="btn btn-primary btn-sm ml-auto" disabled={pending || !batchRule} onClick={sendBatch}>{pending ? "Sending…" : `Send to ${selected.size}`}</button>
          <button className="btn btn-sm" onClick={() => setSelected(new Set())}>Clear</button>
        </div>
      )}
      {notice && (
        <div className={`rounded-md border px-3 py-2 text-[13px] ${notice.ok ? "border-accent/30 bg-accent-soft text-accent" : "border-danger/30 bg-danger-soft text-danger"}`}>
          {notice.text} <button className="ml-2 underline" onClick={() => setNotice(null)}>dismiss</button>
        </div>
      )}

      <div className="card overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              {canEdit && (
                <th className="w-8 print:hidden">
                  <input type="checkbox" aria-label="Select all" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(rows.map((r) => r.id)))} />
                </th>
              )}
              <th>Patient</th>
              <th>Phone</th>
              <th>Recall</th>
              <th>Due</th>
              <th>Last done</th>
              <th>Last contact</th>
              <th>Booked</th>
              <th className="print:hidden" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const d = daysUntil(today, r.due);
              const age = ageFrom(r.birthDate, today);
              const bookDate = r.due > today ? r.due : today;
              return (
                <tr key={r.id} className={selected.has(r.id) ? "bg-accent-soft/40" : ""}>
                  {canEdit && (
                    <td className="print:hidden">
                      <input type="checkbox" aria-label={`Select ${r.firstName} ${r.lastName}`} checked={selected.has(r.id)} onChange={() => toggle(r.id)} />
                    </td>
                  )}
                  <td>
                    <Link href={`/patients/${r.patientId}?tab=appointments`} className="font-medium whitespace-nowrap hover:underline">{r.lastName}, {r.firstName}</Link>
                    <div className="text-[11px] text-muted">#{r.chartNo}{age !== null ? ` · ${age}y` : ""}{r.contactPref ? ` · prefers ${r.contactPref === "phone" ? "a call" : r.contactPref}` : ""}</div>
                  </td>
                  <td className="whitespace-nowrap">
                    {r.phone ?? r.guarantorPhone ?? <span className="text-muted">—</span>}
                    <div className="text-[11px] text-muted">{r.textOk ? "texts OK" : "no texts"}{r.email && r.emailOk ? " · email" : ""}</div>
                  </td>
                  <td>
                    <span className="whitespace-nowrap">{r.typeName}</span>
                    {r.alsoDue.length > 0 && <div className="text-[11px] whitespace-nowrap text-muted">+ {r.alsoDue.join(", ")}</div>}
                    {r.note && <div className="max-w-48 truncate text-[11px] text-muted" title={r.note}>{r.note}</div>}
                  </td>
                  <td className="whitespace-nowrap">
                    <span className={d < 0 ? "font-medium text-danger" : d <= 14 ? "font-medium text-warn" : ""}>{formatDate(r.due)}</span>
                    <div className="text-[11px] text-muted">
                      {d < 0 ? `${-d} days overdue` : d === 0 ? "today" : `in ${d} days`}
                      {r.dueSource === "override" ? " · set by hand" : r.dueSource === "assigned" ? " · never done here" : ""}
                    </div>
                  </td>
                  <td className="whitespace-nowrap">{formatDate(r.lastDone)}</td>
                  <td className="text-[12px]">
                    {r.lastContactAt ? (
                      <>
                        {new Date(r.lastContactAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })} · {r.lastContactChannel === "sms" ? "text" : r.lastContactChannel?.replace("_", " ")}
                        <div className="text-[11px] text-muted">
                          {r.lastContactOutcome ? CONTACT_OUTCOMES[r.lastContactOutcome as keyof typeof CONTACT_OUTCOMES] ?? r.lastContactOutcome : r.lastContactPurpose === "recall_reminder" ? "reminder" : ""}
                          {r.attempts90 > 1 ? ` · ${r.attempts90} tries in 90 days` : ""}
                        </div>
                      </>
                    ) : (
                      <span className="text-muted">—</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap text-[12px]">
                    {r.bookedDate ? (
                      <Link className="text-accent hover:underline" href={`/schedule?date=${r.bookedDate}`}>{formatDate(r.bookedDate, { year: undefined })} {minToLabel(r.bookedStart ?? 0)}</Link>
                    ) : r.nextApptDate ? (
                      <span className="text-muted" title="Has another appointment coming up">other visit {formatDate(r.nextApptDate, { year: undefined })}</span>
                    ) : (
                      <span className="text-muted">—</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap text-right print:hidden">
                    {canEdit && (
                      <div className="flex justify-end gap-1">
                        {!r.bookedId && <Link className="btn btn-sm" href={`/schedule?date=${bookDate}&book=${r.patientId}&recall=${r.recallTypeId}`}>Book</Link>}
                        {!r.bookedId && <Link className="btn btn-sm" href={`/schedule?date=${bookDate}&find=1&book=${r.patientId}&recall=${r.recallTypeId}`}>Find time</Link>}
                        <button className="btn btn-sm" onClick={() => setDialog({ kind: "log", row: r })}>Log call</button>
                        <button className="btn btn-sm" onClick={() => setDialog({ kind: "message", row: r })}>Message</button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
            {!rows.length && (
              <tr>
                <td colSpan={canEdit ? 9 : 8} className="py-8 text-center text-muted">Nobody matches. Try a wider date range, or &ldquo;Everyone&rdquo;.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {dialog?.kind === "log" && (
        <LogContactDialog patient={asPatient(dialog.row)} recall={{ typeId: dialog.row.recallTypeId, typeName: dialog.row.typeName }} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === "message" && (
        <MessageDialog
          patient={asPatient(dialog.row)}
          recall={{ typeId: dialog.row.recallTypeId, typeName: dialog.row.typeName, due: dialog.row.due }}
          templates={rules}
          practice={practice}
          devOutbox={props.devOutbox}
          today={today}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
