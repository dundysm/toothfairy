"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { LogContactDialog, MessageDialog, type ContactPatient } from "@/components/contact-dialogs";
import type { UnscheduledFilters, UnscheduledRow } from "@/db/followup";
import { reasonFor } from "@/lib/asap";
import { daysBetween, formatDate, minToLabel } from "@/lib/dates";
import { money } from "@/lib/money";
import { CONTACT_OUTCOMES, FOLLOWUP_TEMPLATES } from "@/lib/recall";

const PLAN: Record<string, string> = { accepted: "bg-accent-soft text-accent", proposed: "bg-warn-soft text-warn", "not on a plan": "bg-bg text-muted" };

export function UnscheduledList(props: {
  rows: UnscheduledRow[];
  filters: UnscheduledFilters;
  today: string;
  providers: { id: number; abbr: string; name: string }[];
  practice: { name: string; phone: string };
  devOutbox: boolean;
  canEdit: boolean;
}) {
  const { rows, filters, today, providers, practice, canEdit } = props;
  const router = useRouter();
  const [dialog, setDialog] = useState<{ kind: "log" | "message"; row: UnscheduledRow } | null>(null);
  const [open, setOpen] = useState<Set<number>>(new Set());

  const setFilter = (patch: Record<string, string | null>) => {
    const cur: Record<string, string | null> = {
      plan: filters.plan === "all" ? null : filters.plan,
      prov: filters.providerId ? String(filters.providerId) : null,
      min: filters.minCents ? String(filters.minCents / 100) : null,
      age: filters.olderThanDays ? String(filters.olderThanDays) : null,
      hide: filters.hideBooked ? "1" : null,
      ...patch,
    };
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(cur)) if (v) q.set(k, v);
    router.push(`/recall/unscheduled${q.size ? `?${q}` : ""}`);
  };
  const total = rows.reduce((t, r) => t + r.totalCents, 0);
  const asPatient = (r: UnscheduledRow): ContactPatient => ({ id: r.patientId, name: r.name, firstName: r.firstName, phone: r.phone, email: r.email, textOk: r.textOk, emailOk: r.emailOk });
  const about = { topic: "treatment" as const, label: "unscheduled treatment" };

  return (
    <div className="p-6">
      <div className="flex flex-wrap items-end gap-3 print:hidden">
        <label>
          <span className="label">Plan</span>
          <select className="input w-44" value={filters.plan} onChange={(e) => setFilter({ plan: e.target.value === "all" ? null : e.target.value })}>
            <option value="all">Accepted and proposed</option>
            <option value="accepted">Accepted only</option>
            <option value="proposed">Proposed only</option>
          </select>
        </label>
        <label>
          <span className="label">Provider</span>
          <select className="input w-44" value={filters.providerId ?? ""} onChange={(e) => setFilter({ prov: e.target.value || null })}>
            <option value="">Everyone</option>
            {providers.map((p) => <option key={p.id} value={p.id}>{p.abbr} · {p.name}</option>)}
          </select>
        </label>
        <label>
          <span className="label">At least</span>
          <select className="input w-32" value={filters.minCents / 100} onChange={(e) => setFilter({ min: e.target.value === "0" ? null : e.target.value })}>
            {[0, 100, 500, 1000, 2500].map((v) => <option key={v} value={v}>{v ? `$${v.toLocaleString()}` : "Any amount"}</option>)}
          </select>
        </label>
        <label>
          <span className="label">Planned</span>
          <select className="input w-40" value={filters.olderThanDays} onChange={(e) => setFilter({ age: e.target.value === "0" ? null : e.target.value })}>
            <option value={0}>Any time</option>
            <option value={30}>Over 30 days ago</option>
            <option value={90}>Over 90 days ago</option>
            <option value={180}>Over 6 months ago</option>
          </select>
        </label>
        <label className="flex items-center gap-1.5 pb-2 text-[13px]">
          <input type="checkbox" checked={filters.hideBooked} onChange={(e) => setFilter({ hide: e.target.checked ? "1" : null })} />
          Hide patients with a visit booked
        </label>
        <button className="btn btn-sm mb-1 ml-auto" onClick={() => window.print()}>Print call list</button>
      </div>

      <p className="mt-4 text-[13px] text-muted">
        <strong className="text-ink">{rows.length}</strong> patient{rows.length === 1 ? "" : "s"} with <strong className="text-ink">{money(total)}</strong> of treatment planned but not booked. Treatment on a cancelled, broken or past visit that wasn&apos;t done shows up here again.
      </p>

      <div className="card mt-3 overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th>Patient</th>
              <th>Treatment</th>
              <th className="text-right">Amount</th>
              <th>Planned</th>
              <th>Next visit</th>
              <th>Last follow-up</th>
              {canEdit && <th className="print:hidden" />}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const expanded = open.has(r.patientId);
              const shown = expanded ? r.items : r.items.slice(0, 3);
              return (
                <tr key={r.patientId} className="align-top">
                  <td>
                    <Link className="font-medium hover:underline" href={`/patients/${r.patientId}?tab=plans`}>{r.name}</Link>
                    <div className="text-[11px] text-muted">#{r.chartNo}{r.phone ? ` · ${r.phone}` : ""}</div>
                  </td>
                  <td className="text-[12.5px]">
                    <ul>
                      {shown.map((i) => (
                        <li key={i.id}>
                          {reasonFor([i])} <span className="text-muted">· {money(i.feeCents)}</span>
                        </li>
                      ))}
                    </ul>
                    {r.items.length > 3 && (
                      <button className="text-[11px] text-accent underline print:hidden" onClick={() => setOpen((s) => { const n = new Set(s); if (n.has(r.patientId)) n.delete(r.patientId); else n.add(r.patientId); return n; })}>
                        {expanded ? "show less" : `+${r.items.length - 3} more`}
                      </button>
                    )}
                    <div className="mt-0.5 flex flex-wrap gap-1">
                      {r.planStatuses.map((st) => <span key={st} className={`chip px-1.5 py-0 text-[10px] ${PLAN[st] ?? ""}`}>{st}</span>)}
                    </div>
                  </td>
                  <td className="text-right font-medium whitespace-nowrap">{money(r.totalCents)}</td>
                  <td className="text-[12px] whitespace-nowrap">
                    {formatDate(r.oldest)}
                    <div className="text-[11px] text-muted">{daysBetween(r.oldest, today)} days ago</div>
                  </td>
                  <td className="text-[12px]">
                    {r.nextVisit ? (
                      <>
                        <span className="whitespace-nowrap">{formatDate(r.nextVisit.date, { month: "short", day: "numeric", year: undefined })} {minToLabel(r.nextVisit.startMin)}</span>
                        <div className="text-[11px] text-muted">{r.nextVisit.reason ?? ""}</div>
                      </>
                    ) : (
                      <span className="text-muted">None</span>
                    )}
                  </td>
                  <td className="text-[12px]">
                    {r.lastContact ? (
                      <>
                        {formatDate(r.lastContact.at.slice(0, 10), { month: "short", day: "numeric", year: undefined })}
                        <div className="text-[11px] text-muted">
                          {r.lastContact.channel === "sms" ? "Text" : r.lastContact.channel === "email" ? "Email" : r.lastContact.channel === "phone" ? "Call" : r.lastContact.channel}
                          {r.lastContact.outcome ? ` · ${CONTACT_OUTCOMES[r.lastContact.outcome as keyof typeof CONTACT_OUTCOMES] ?? r.lastContact.outcome}` : ""}
                        </div>
                      </>
                    ) : (
                      <span className="text-muted">Never</span>
                    )}
                  </td>
                  {canEdit && (
                    <td className="whitespace-nowrap print:hidden">
                      <div className="flex justify-end gap-1.5">
                        <Link className="btn btn-primary btn-sm" href={`/schedule?date=${today}&book=${r.patientId}&tx=1`}>Book</Link>
                        <Link className="btn btn-sm" href={`/schedule?date=${today}&find=1&book=${r.patientId}&tx=1`}>Find time</Link>
                        <button className="btn btn-sm" onClick={() => setDialog({ kind: "log", row: r })}>Log call</button>
                        <button className="btn btn-sm" onClick={() => setDialog({ kind: "message", row: r })}>Message</button>
                      </div>
                    </td>
                  )}
                </tr>
              );
            })}
            {!rows.length && (
              <tr>
                <td colSpan={canEdit ? 7 : 6} className="py-8 text-center text-muted">No planned treatment waiting to be booked{filters.plan !== "all" || filters.minCents || filters.olderThanDays || filters.providerId ? " with these filters" : ""}.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {dialog?.kind === "log" && <LogContactDialog patient={asPatient(dialog.row)} recall={null} about={about} onClose={() => setDialog(null)} />}
      {dialog?.kind === "message" && (
        <MessageDialog patient={asPatient(dialog.row)} recall={null} about={about} templates={FOLLOWUP_TEMPLATES.treatment} practice={practice} devOutbox={props.devOutbox} onClose={() => setDialog(null)} />
      )}
    </div>
  );
}
