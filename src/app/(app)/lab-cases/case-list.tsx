"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { LabCaseForm, type LabOption } from "@/components/lab-case-form";
import type { LabCaseRow, LabView } from "@/db/lab";
import { formatDate, minToLabel } from "@/lib/dates";
import { LAB_STATUS_LABEL } from "@/lib/lab";
import { money } from "@/lib/money";
import { StatusDialog, type StatusKind } from "./status-dialogs";

const short = (d: string | null) => (d ? formatDate(d, { weekday: "short", month: "short", day: "numeric", year: undefined }) : "—");

const VIEW_LABEL: Record<LabView, string> = {
  attention: "Needs attention",
  unsent: "Not sent",
  out: "At the lab",
  back: "Back in office",
  open: "All open",
  done: "Seated & cancelled",
};

export const ALERT_CLASS = { danger: "text-danger", warn: "text-warn", ok: "text-accent", info: "text-muted" } as const;

export function CaseList(props: {
  rows: LabCaseRow[];
  view: LabView;
  counts: Record<Exclude<LabView, "done">, number>;
  filters: { labId: number | null; providerId: number | null };
  labs: LabOption[];
  dentists: { id: number; name: string; abbr: string }[];
  defaultProviderId: number | null;
  closed: string[];
  today: string;
  canEdit: boolean;
  canChart: boolean;
}) {
  const { rows, view, counts, filters, today, canEdit } = props;
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const [status, setStatus] = useState<{ kind: StatusKind; row: LabCaseRow } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const href = (over: Partial<{ view: LabView; lab: number | null; prov: number | null }>) => {
    const p = new URLSearchParams();
    const v = over.view ?? view;
    const lab = "lab" in over ? over.lab : filters.labId;
    const prov = "prov" in over ? over.prov : filters.providerId;
    p.set("view", v);
    if (lab) p.set("lab", String(lab));
    if (prov) p.set("prov", String(prov));
    return `/lab-cases?${p}`;
  };
  const next = (r: LabCaseRow): { kind: StatusKind; label: string } | null =>
    r.status === "created" ? { kind: "send", label: "Mark sent" } : r.status === "sent" ? { kind: "receive", label: "Check in" } : r.status === "received" ? { kind: "seat", label: "Seated" } : null;

  return (
    <div className="p-6">
      <div className="flex flex-wrap items-center gap-2">
        {(Object.keys(VIEW_LABEL) as LabView[]).map((v) => (
          <Link key={v} href={href({ view: v })} className={`rounded-full border px-3 py-1 text-[12.5px] ${v === view ? "border-accent bg-accent text-white" : "border-line bg-panel hover:border-accent/50"}`}>
            {VIEW_LABEL[v]}
            {v !== "done" && <span className={`ml-1.5 ${v === view ? "text-white/80" : v === "attention" && counts.attention ? "font-semibold text-danger" : "text-muted"}`}>{counts[v]}</span>}
          </Link>
        ))}
        <div className="ml-auto flex items-center gap-2">
          <select className="input py-1 text-[12.5px]" aria-label="Lab" value={filters.labId ?? ""} onChange={(e) => router.push(href({ lab: Number(e.target.value) || null }))}>
            <option value="">All labs</option>
            {props.labs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
          <select className="input py-1 text-[12.5px]" aria-label="Dentist" value={filters.providerId ?? ""} onChange={(e) => router.push(href({ prov: Number(e.target.value) || null }))}>
            <option value="">All dentists</option>
            {props.dentists.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
          {canEdit && <button className="btn btn-primary btn-sm whitespace-nowrap" onClick={() => setCreating(true)}>New case</button>}
        </div>
      </div>

      {notice && (
        <div className="mt-3 rounded-md border border-accent/30 bg-accent-soft px-3 py-2 text-[13px] text-accent">
          {notice} <button className="ml-2 underline" onClick={() => setNotice(null)}>dismiss</button>
        </div>
      )}

      <div className="card mt-3 overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th>Patient</th>
              <th>Case</th>
              <th>Lab</th>
              <th>Sent</th>
              <th>Due back</th>
              <th>Seat visit</th>
              <th>Status</th>
              {canEdit && <th />}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const n = next(r);
              const late = r.status === "sent" && r.dueOn != null && r.dueOn < today;
              return (
                <tr key={r.id} className="align-top">
                  <td>
                    <Link className="font-medium hover:underline" href={`/patients/${r.patientId}?tab=lab`}>{r.patientName}</Link>
                    <div className="text-[11px] text-muted">#{r.chartNo}{r.phone ? ` · ${r.phone}` : ""}</div>
                  </td>
                  <td className="text-[12.5px]">
                    <Link className="hover:underline" href={`/lab-cases/${r.id}`}>{r.description}</Link>
                    <div className="text-[11px] text-muted">
                      Case #{r.id}{r.providerAbbr ? ` · ${r.providerAbbr}` : ""}{r.remakeOfId ? ` · remake of #${r.remakeOfId}` : ""}
                      {view === "done" && r.costCents != null ? ` · ${money(r.costCents)}` : ""}
                    </div>
                  </td>
                  <td className="text-[12.5px]">{r.labName}</td>
                  <td className="text-[12.5px] whitespace-nowrap">{short(r.sentOn)}</td>
                  <td className={`text-[12.5px] whitespace-nowrap ${late ? "font-medium text-danger" : ""}`}>{r.status === "received" || r.status === "seated" ? <span className="text-muted">back {short(r.receivedOn)}</span> : short(r.dueOn)}</td>
                  <td className="text-[12.5px] whitespace-nowrap">
                    {r.seat ? (
                      <Link className="hover:underline" href={`/schedule?date=${r.seat.date}&appt=${r.seat.id}`}>{short(r.seat.date)} {minToLabel(r.seat.startMin)}</Link>
                    ) : r.status === "seated" ? (
                      <span className="text-muted">seated {short(r.seatedOn)}</span>
                    ) : (
                      <span className="text-muted">none</span>
                    )}
                  </td>
                  <td className="text-[12.5px]">
                    <div className="font-medium">{LAB_STATUS_LABEL[r.status]}</div>
                    {r.alert && r.alert.level !== "ok" && <div className={`text-[11.5px] ${ALERT_CLASS[r.alert.level]}`}>{r.alert.text}</div>}
                  </td>
                  {canEdit && (
                    <td className="whitespace-nowrap">
                      <div className="flex justify-end gap-1.5">
                        {r.status === "received" && !r.seat && (
                          <Link className="btn btn-sm" href={`/schedule?date=${today}&book=${r.patientId}&tx=1`}>Book seat</Link>
                        )}
                        {n && <button className="btn btn-sm" onClick={() => setStatus({ kind: n.kind, row: r })}>{n.label}</button>}
                      </div>
                    </td>
                  )}
                </tr>
              );
            })}
            {!rows.length && (
              <tr>
                <td colSpan={canEdit ? 8 : 7} className="py-8 text-center text-muted">
                  {view === "attention" ? "Nothing needs attention: every case is on track." : "No cases here."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {creating && (
        <LabCaseForm
          patient={null}
          labs={props.labs}
          dentists={props.dentists}
          defaultProviderId={props.defaultProviderId}
          closed={props.closed}
          today={today}
          onClose={() => setCreating(false)}
          onCreated={(id) => router.push(`/lab-cases/${id}`)}
        />
      )}
      {status && (
        <StatusDialog
          kind={status.kind}
          c={{ ...status.row, turnaround: status.row.turnaround }}
          today={today}
          closed={props.closed}
          canChart={props.canChart}
          onClose={() => setStatus(null)}
          onDone={(note) => {
            setNotice(`${status.row.patientName}: ${status.kind === "send" ? "marked sent" : status.kind === "receive" ? "checked in" : "marked seated"}.${note ? ` ${note}` : ""}`);
            setStatus(null);
          }}
        />
      )}
    </div>
  );
}
