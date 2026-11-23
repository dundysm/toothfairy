"use client";

import { useEffect, useState, useTransition } from "react";
import { receiveCase, seatCase, sendCase } from "@/app/lab-actions";
import { formatDate } from "@/lib/dates";
import { addWorkingDays } from "@/lib/lab";
import { parseMoney } from "@/lib/money";

export type StatusCase = { id: number; description: string; patientName: string; labName: string; dueOn: string | null; turnaround: number; plannedCount: number };
export type StatusKind = "send" | "receive" | "seat";

const short = (d: string) => formatDate(d, { weekday: "short", month: "short", day: "numeric", year: undefined });

/** The small forms for moving a case along: sent, checked in, seated. */
export function StatusDialog({ kind, c, today, closed, canChart, onClose, onDone }: { kind: StatusKind; c: StatusCase; today: string; closed: string[]; canChart: boolean; onClose: () => void; onDone: (note?: string) => void }) {
  const [date, setDate] = useState(today);
  const [due, setDue] = useState<string | null>(null);
  const [shipping, setShipping] = useState("");
  const [labNo, setLabNo] = useState("");
  const [note, setNote] = useState("");
  const [cost, setCost] = useState("");
  const [invoice, setInvoice] = useState("");
  const [complete, setComplete] = useState(canChart && c.plannedCount > 0);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const autoDue = addWorkingDays(date, c.turnaround, closed);
  const dueOn = due ?? autoDue;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function save() {
    start(async () => {
      let r;
      if (kind === "send") r = await sendCase(c.id, { sentOn: date, dueOn, shipping, labCaseNo: labNo });
      else if (kind === "receive") {
        const costCents = cost.trim() ? parseMoney(cost) : null;
        if (cost.trim() && costCents == null) return setError("That lab fee doesn't look like an amount");
        r = await receiveCase(c.id, { receivedOn: date, note, costCents, invoiceNo: invoice });
      } else r = await seatCase(c.id, date, complete);
      if (r.ok) onDone(r.note);
      else setError(r.error);
    });
  }

  const title = kind === "send" ? "Mark sent to the lab" : kind === "receive" ? "Check in from the lab" : "Mark seated";
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 pt-24" onMouseDown={onClose}>
      <div onMouseDown={(e) => e.stopPropagation()} className="card w-[440px] p-5 text-[13px] shadow-xl">
        <h2 className="text-[15px] font-semibold">{title}</h2>
        <p className="text-xs text-muted">{c.patientName} · {c.description} · {c.labName}</p>
        <div className="mt-3 flex flex-col gap-3">
          <label className="flex flex-col gap-1">
            <span className="label">{kind === "send" ? "Sent" : kind === "receive" ? "Received" : "Seated"}</span>
            <input type="date" className="input" value={date} max={today} onChange={(e) => { setDate(e.target.value); setDue(null); }} />
          </label>
          {kind === "send" && (
            <>
              <label className="flex flex-col gap-1">
                <span className="label">Due back</span>
                <input type="date" className="input" value={dueOn} min={date} onChange={(e) => setDue(e.target.value || null)} />
                <span className="text-[11.5px] text-muted">{c.turnaround} working days: {short(autoDue)}</span>
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="flex flex-col gap-1">
                  <span className="label">Courier / tracking</span>
                  <input className="input" value={shipping} maxLength={120} onChange={(e) => setShipping(e.target.value)} />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="label">Lab&apos;s case #</span>
                  <input className="input" value={labNo} maxLength={60} onChange={(e) => setLabNo(e.target.value)} />
                </label>
              </div>
            </>
          )}
          {kind === "receive" && (
            <>
              {c.dueOn && <p className="text-[12px] text-muted">Was due {short(c.dueOn)}.</p>}
              <label className="flex flex-col gap-1">
                <span className="label">Checked: fit, shade, anything wrong</span>
                <input className="input" value={note} maxLength={500} placeholder="e.g. Margins and contacts good" onChange={(e) => setNote(e.target.value)} />
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="flex flex-col gap-1">
                  <span className="label">Lab fee</span>
                  <input className="input" inputMode="decimal" value={cost} placeholder="$" onChange={(e) => setCost(e.target.value)} />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="label">Invoice #</span>
                  <input className="input" value={invoice} maxLength={60} onChange={(e) => setInvoice(e.target.value)} />
                </label>
              </div>
            </>
          )}
          {kind === "seat" && c.plannedCount > 0 && (
            <label className={`flex items-start gap-2 ${canChart ? "" : "text-muted"}`}>
              <input type="checkbox" className="mt-0.5" disabled={!canChart} checked={complete} onChange={(e) => setComplete(e.target.checked)} />
              <span>
                Also complete its {c.plannedCount} planned procedure{c.plannedCount === 1 ? "" : "s"} (posts the charges)
                {!canChart && <span className="block text-[11.5px]">Your role can&apos;t complete procedures; the dentist or assistant can from the chart.</span>}
              </span>
            </label>
          )}
        </div>
        {error && <p className="mt-3 text-danger">{error}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button className="btn btn-sm" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary btn-sm" disabled={pending} onClick={save}>{kind === "send" ? "Mark sent" : kind === "receive" ? "Check in" : "Mark seated"}</button>
        </div>
      </div>
    </div>
  );
}
