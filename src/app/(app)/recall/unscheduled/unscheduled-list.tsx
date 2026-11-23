"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { sendTreatmentBatch } from "@/app/followup-actions";
import { hasUsableBenefits, SORT_LABEL, usableCents, type AcceptanceStats, type FollowupSort } from "@/lib/treatment-followup";
import type { FollowupRow } from "@/server/followup";
import { CsvButton } from "@/components/csv-button";
import { dollars } from "@/lib/report-builder";
import { LogContactDialog, MessageDialog, type ContactPatient } from "@/components/contact-dialogs";
import type { UnscheduledFilters } from "@/db/followup";
import { reasonFor } from "@/lib/asap";
import { daysBetween, formatDate, minToLabel } from "@/lib/dates";
import { money } from "@/lib/money";
import { CONTACT_OUTCOMES, FOLLOWUP_TEMPLATES } from "@/lib/recall";

const PLAN: Record<string, string> = { accepted: "bg-accent-soft text-accent", proposed: "bg-warn-soft text-warn", "not on a plan": "bg-bg text-muted" };

type UnscheduledRow = FollowupRow;

export function UnscheduledList(props: {
  rows: UnscheduledRow[];
  filters: UnscheduledFilters;
  sort: FollowupSort;
  insOnly: boolean;
  benefitYear: { renews: string; days: number; yearEnd: boolean };
  acceptance: AcceptanceStats & { ratePct: number | null; dollarRatePct: number | null };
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
  const [picked, setPicked] = useState<number[]>([]);
  const [templateId, setTemplateId] = useState(props.benefitYear.yearEnd ? -3 : -1);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [sending, startSend] = useTransition();
  const renews = formatDate(props.benefitYear.renews, { month: "long", day: "numeric", year: undefined });
  const withBenefitsLeft = rows.filter(hasUsableBenefits);
  const unused = withBenefitsLeft.reduce((t, r) => t + usableCents(r.benefits), 0);
  const a = props.acceptance;
  function sendBatch() {
    startSend(async () => {
      const r = await sendTreatmentBatch(picked, templateId);
      setNotice(r.ok ? { ok: true, text: r.message } : { ok: false, text: r.error });
      if (r.ok) setPicked([]);
    });
  }

  const setFilter = (patch: Record<string, string | null>) => {
    const cur: Record<string, string | null> = {
      plan: filters.plan === "all" ? null : filters.plan,
      prov: filters.providerId ? String(filters.providerId) : null,
      min: filters.minCents ? String(filters.minCents / 100) : null,
      age: filters.olderThanDays ? String(filters.olderThanDays) : null,
      hide: filters.hideBooked ? "1" : null,
      sort: props.sort === "amount" ? null : props.sort,
      ins: props.insOnly ? "1" : null,
      ...patch,
    };
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(cur)) if (v) q.set(k, v);
    router.push(`/recall/unscheduled${q.size ? `?${q}` : ""}`);
  };
  const total = rows.reduce((t, r) => t + r.totalCents, 0);
  const asPatient = (r: UnscheduledRow): ContactPatient => ({ id: r.patientId, name: r.name, firstName: r.firstName, phone: r.phone, email: r.email, textOk: r.textOk, emailOk: r.emailOk });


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
        <label className="flex items-center gap-1.5 pb-2 text-[13px]">
          <input type="checkbox" checked={props.insOnly} onChange={(e) => setFilter({ ins: e.target.checked ? "1" : null })} />
          Insurance would still pay
        </label>
        <label>
          <span className="label">Order</span>
          <select className="input w-56" value={props.sort} onChange={(e) => setFilter({ sort: e.target.value === "amount" ? null : e.target.value })}>
            {Object.entries(SORT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <button className="btn btn-sm mb-1 ml-auto" onClick={() => window.print()}>Print call list</button>
        <CsvButton
          className="btn btn-sm mb-1"
          name="Treatment follow-up"
          today={props.today}
          header={["Chart #", "Patient", "Phone", "Email", "Treatment", "Amount", "Insurance estimate", "Patient estimate", "PPO discount", "Plan", "Benefits left this year", "Deductible to go", "Planned since", "Plan status", "Next visit", "Last contact"]}
          rows={() =>
            rows.map((r) => [
              r.chartNo,
              r.name,
              r.phone,
              r.email,
              r.items.map((i) => `${i.code}${i.tooth ? ` #${i.tooth}` : ""}${i.surfaces ? ` ${i.surfaces}` : ""}`).join("; "),
              dollars(r.totalCents),
              dollars(r.benefits?.insuranceCents),
              dollars(r.benefits ? r.benefits.patientCents : r.totalCents),
              dollars(r.benefits?.writeoffCents),
              r.benefits?.label,
              r.benefits ? (r.benefits.remainingCents == null ? "no annual max" : dollars(r.benefits.remainingCents)) : null,
              dollars(r.benefits?.deductibleLeftCents),
              r.oldest,
              r.planStatuses.join("; "),
              r.nextVisit?.date,
              r.lastContact ? r.lastContact.at.slice(0, 10) : null,
            ])
          }
        />
      </div>

      {props.benefitYear.yearEnd && withBenefitsLeft.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-3 rounded-md border border-accent/30 bg-accent-soft px-3 py-2 text-[13px] text-accent print:hidden">
          <span>
            Insurance benefits renew <strong>{renews}</strong> ({props.benefitYear.days} days). <strong>{withBenefitsLeft.length}</strong> patient{withBenefitsLeft.length === 1 ? "" : "s"} here could still use about <strong>{money(unused)}</strong> of this year&apos;s benefits toward planned treatment.
          </span>
          {canEdit && (
            <button className="btn btn-sm ml-auto" onClick={() => { setPicked(withBenefitsLeft.map((r) => r.patientId)); setTemplateId(-3); }}>
              Select them
            </button>
          )}
        </div>
      )}

      <p className="mt-4 text-[13px] text-muted">
        <strong className="text-ink">{rows.length}</strong> patient{rows.length === 1 ? "" : "s"} with <strong className="text-ink">{money(total)}</strong> of treatment planned but not booked. Treatment on a cancelled, broken or past visit that wasn&apos;t done shows up here again.
        {a.presented > 0 && (
          <span className="ml-1">
            Case acceptance, last 90 days: <strong className="text-ink">{a.ratePct}%</strong> of {a.presented} plan{a.presented === 1 ? "" : "s"} accepted ({a.dollarRatePct}% of {money(a.presentedCents)}){a.open ? `, ${a.open} still undecided` : ""}.
          </span>
        )}
      </p>

      {canEdit && picked.length > 0 && (
        <div className="sticky top-0 z-10 mt-3 flex flex-wrap items-center gap-2 rounded-md border border-line bg-panel px-3 py-2 text-[13px] shadow-sm print:hidden">
          <strong>{picked.length} selected</strong>
          <select className="input w-72 py-1" value={templateId} onChange={(e) => setTemplateId(Number(e.target.value))} aria-label="Message">
            {FOLLOWUP_TEMPLATES.treatment.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <button className="btn btn-primary btn-sm" disabled={sending} onClick={sendBatch}>{sending ? "Sending…" : "Send text or email"}</button>
          <button className="text-xs text-muted underline" onClick={() => setPicked([])}>clear</button>
          <span className="text-[11.5px] text-muted">Each patient gets a text if they&apos;ve agreed to texts, otherwise an email.{templateId === -3 ? " Patients with no benefits left are skipped." : ""}</span>
        </div>
      )}
      {notice && (
        <div className={`mt-3 rounded-md border px-3 py-2 text-[13px] ${notice.ok ? "border-accent/30 bg-accent-soft text-accent" : "border-danger/30 bg-danger-soft text-danger"}`}>
          {notice.text} <button className="ml-2 underline" onClick={() => setNotice(null)}>dismiss</button>
        </div>
      )}

      <div className="card mt-3 overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              {canEdit && (
                <th className="w-6 print:hidden">
                  <input type="checkbox" aria-label="Select all" checked={rows.length > 0 && picked.length === rows.length} onChange={(e) => setPicked(e.target.checked ? rows.map((r) => r.patientId) : [])} />
                </th>
              )}
              <th>Patient</th>
              <th>Treatment</th>
              <th className="text-right">Amount</th>
              <th>Insurance (estimate)</th>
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
                <tr key={r.patientId} className={`align-top ${picked.includes(r.patientId) ? "bg-accent-soft/40" : ""}`}>
                  {canEdit && (
                    <td className="print:hidden">
                      <input type="checkbox" aria-label={`Select ${r.name}`} checked={picked.includes(r.patientId)} onChange={(e) => setPicked((cur) => (e.target.checked ? [...cur, r.patientId] : cur.filter((x) => x !== r.patientId)))} />
                    </td>
                  )}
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
                  <td className="text-[12px]">
                    {r.benefits ? (
                      <>
                        <div className="whitespace-nowrap">
                          Ins. <span className="font-medium">{money(r.benefits.insuranceCents)}</span> · patient {money(r.benefits.patientCents)}
                          {r.benefits.writeoffCents > 0 && <span className="text-muted"> · PPO discount {money(r.benefits.writeoffCents)}</span>}
                        </div>
                        <div className="text-[11px] text-muted">
                          {r.benefits.label}: {r.benefits.remainingCents == null ? "no annual max" : `${money(r.benefits.remainingCents)} left this year`}
                          {r.benefits.deductibleLeftCents > 0 ? ` · ${money(r.benefits.deductibleLeftCents)} deductible to go` : ""}
                        </div>
                      </>
                    ) : (
                      <span className="text-muted">No insurance</span>
                    )}
                  </td>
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
                <td colSpan={canEdit ? 9 : 7} className="py-8 text-center text-muted">No planned treatment waiting to be booked{filters.plan !== "all" || filters.minCents || filters.olderThanDays || filters.providerId ? " with these filters" : ""}.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {dialog?.kind === "log" && <LogContactDialog patient={asPatient(dialog.row)} recall={null} about={{ topic: "treatment", label: "unscheduled treatment" }} onClose={() => setDialog(null)} />}
      {dialog?.kind === "message" && (
        <MessageDialog
          patient={asPatient(dialog.row)}
          recall={null}
          about={{ topic: "treatment", label: "unscheduled treatment", vars: { benefits: money(usableCents(dialog.row.benefits)), renews } }}
          templates={hasUsableBenefits(dialog.row) ? FOLLOWUP_TEMPLATES.treatment : FOLLOWUP_TEMPLATES.treatment.filter((t) => t.id !== -3)}
          practice={practice}
          devOutbox={props.devOutbox}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
