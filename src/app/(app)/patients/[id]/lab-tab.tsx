"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { LabCaseForm, type LabOption } from "@/components/lab-case-form";
import type { LabCaseRow } from "@/db/lab";
import { formatDate, minToLabel } from "@/lib/dates";
import { LAB_STATUS_LABEL } from "@/lib/lab";

const short = (d: string | null) => (d ? formatDate(d, { month: "short", day: "numeric", year: "numeric" }) : "—");
const ALERT = { danger: "text-danger", warn: "text-warn", ok: "text-accent", info: "text-muted" } as const;

/** A patient's lab cases, open first, with a button to write up a new one. */
export function LabTab(props: { patient: { id: number; name: string }; rows: LabCaseRow[]; labs: LabOption[]; dentists: { id: number; name: string }[]; defaultProviderId: number | null; closed: string[]; today: string; canEdit: boolean }) {
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const rows = [...props.rows].sort((a, b) => Number(a.status === "seated" || a.status === "cancelled") - Number(b.status === "seated" || b.status === "cancelled"));
  return (
    <div className="card overflow-hidden">
      <div className="flex items-center border-b border-line px-4 py-2.5">
        <h2 className="text-[13px] font-semibold">Lab cases</h2>
        {props.canEdit && <button className="btn btn-sm ml-auto" onClick={() => setCreating(true)}>+ New lab case</button>}
      </div>
      <table className="table">
        <thead>
          <tr>
            <th>Case</th>
            <th>Lab</th>
            <th>Sent</th>
            <th>Due back</th>
            <th>Seat visit</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className={`align-top ${r.status === "cancelled" ? "text-muted" : ""}`}>
              <td>
                <Link className="font-medium hover:underline" href={`/lab-cases/${r.id}`}>{r.description}</Link>
                <div className="text-[11px] text-muted">#{r.id}{r.providerAbbr ? ` · ${r.providerAbbr}` : ""}{r.remakeOfId ? ` · remake of #${r.remakeOfId}` : ""}</div>
              </td>
              <td className="text-[12.5px]">{r.labName}</td>
              <td className="text-[12.5px]">{short(r.sentOn)}</td>
              <td className="text-[12.5px]">{r.receivedOn ? <span className="text-muted">back {short(r.receivedOn)}</span> : short(r.dueOn)}</td>
              <td className="text-[12.5px]">
                {r.seat ? <Link className="hover:underline" href={`/schedule?date=${r.seat.date}&appt=${r.seat.id}`}>{short(r.seat.date)} {minToLabel(r.seat.startMin)}</Link> : r.seatedOn ? <span className="text-muted">seated {short(r.seatedOn)}</span> : <span className="text-muted">none</span>}
              </td>
              <td className="text-[12.5px]">
                <div className="font-medium">{LAB_STATUS_LABEL[r.status]}</div>
                {r.alert && r.alert.level !== "ok" && <div className={`text-[11.5px] ${ALERT[r.alert.level]}`}>{r.alert.text}</div>}
              </td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={6} className="py-6 text-center text-muted">No lab cases.</td></tr>}
        </tbody>
      </table>
      {creating && (
        <LabCaseForm
          patient={props.patient}
          labs={props.labs}
          dentists={props.dentists}
          defaultProviderId={props.defaultProviderId}
          closed={props.closed}
          today={props.today}
          onClose={() => setCreating(false)}
          onCreated={(id) => router.push(`/lab-cases/${id}`)}
        />
      )}
    </div>
  );
}
