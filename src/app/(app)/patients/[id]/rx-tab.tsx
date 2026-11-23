"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { voidPrescription } from "@/app/rx-actions";
import { RxDialog, type Prescriber, type RxTemplateOption } from "@/components/rx-dialog";
import type { RxRow } from "@/db/rx";
import { formatDate } from "@/lib/dates";
import { dispenseLabel, rxTitle } from "@/lib/rx";

/** A patient's prescriptions, with write, reprint and void. */
export function RxTab(props: {
  patient: { id: number; name: string; allergies: string | null; medicalAlerts: string | null; age: number | null };
  rows: RxRow[];
  templates: RxTemplateOption[];
  prescribers: Prescriber[];
  defaultPrescriberId: number | null;
  canWrite: boolean;
  canManageList: boolean;
}) {
  const router = useRouter();
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function voidIt(r: RxRow) {
    const reason = window.prompt(`Void ${rxTitle(r)} from ${formatDate(r.writtenOn)}? Reason:`);
    if (!reason?.trim()) return;
    start(async () => {
      const res = await voidPrescription(r.id, reason);
      setError(res.ok ? null : res.error);
    });
  }

  return (
    <div className="card overflow-hidden">
      <div className="flex items-center gap-3 border-b border-line px-4 py-2.5">
        <h2 className="text-[13px] font-semibold">Prescriptions</h2>
        <span className={`text-[12px] ${props.patient.allergies ? "font-medium text-danger" : "text-muted"}`}>Allergies: {props.patient.allergies || "none listed"}</span>
        <div className="ml-auto flex items-center gap-3">
          {props.canManageList && <Link className="text-xs text-muted underline" href="/prescriptions/list">Rx list</Link>}
          {props.canWrite && <button className="btn btn-sm" onClick={() => setWriting(true)}>+ Write prescription</button>}
        </div>
      </div>
      {error && <p className="px-4 pt-2 text-[13px] text-danger">{error}</p>}
      <table className="table">
        <thead>
          <tr>
            <th>Written</th>
            <th>Prescription</th>
            <th>Sig</th>
            <th>Prescriber</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {props.rows.map((r) => (
            <tr key={r.id} className={`align-top ${r.voidedAt ? "text-muted" : ""}`}>
              <td className="whitespace-nowrap">{formatDate(r.writtenOn)}</td>
              <td>
                <div className={`font-medium ${r.voidedAt ? "line-through" : ""}`}>
                  {rxTitle(r)}
                  {r.schedule && <span className="ml-1.5 rounded bg-warn-soft px-1 text-[10px] font-semibold text-warn no-underline">C-{r.schedule}</span>}
                </div>
                <div className="text-[11.5px] text-muted">Disp {dispenseLabel(r)} · {r.refills ? `${r.refills} refill${r.refills === 1 ? "" : "s"}` : "no refills"}{r.dispenseAsWritten ? " · DAW" : ""}</div>
                {r.voidedAt && <div className="text-[11.5px]">Voided: {r.voidReason}</div>}
                {r.warnings.length > 0 && <div className="text-[11.5px] text-warn" title={r.warnings.join("\n")}>⚠ {r.warnings.length} warning{r.warnings.length === 1 ? "" : "s"} accepted</div>}
              </td>
              <td className="max-w-md text-[12.5px]">{r.sig}</td>
              <td className="text-[12.5px] whitespace-nowrap">{r.providerName}</td>
              <td className="text-right whitespace-nowrap">
                {!r.voidedAt && (
                  <div className="flex justify-end gap-2 text-xs">
                    <Link className="text-accent underline" href={`/prescriptions/${r.id}`}>{r.printCount ? "Reprint" : "Print"}</Link>
                    {props.canWrite && <button className="text-muted underline" disabled={pending} onClick={() => voidIt(r)}>Void</button>}
                  </div>
                )}
              </td>
            </tr>
          ))}
          {!props.rows.length && <tr><td colSpan={5} className="py-6 text-center text-muted">No prescriptions.</td></tr>}
        </tbody>
      </table>
      {writing && (
        <RxDialog
          patient={props.patient}
          templates={props.templates}
          prescribers={props.prescribers}
          defaultPrescriberId={props.defaultPrescriberId}
          onClose={() => setWriting(false)}
          onWritten={(id) => router.push(`/prescriptions/${id}`)}
        />
      )}
    </div>
  );
}
