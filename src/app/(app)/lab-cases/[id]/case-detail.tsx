"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { addCaseNote, cancelLabCase, remakeLabCase, reopenLabCase, updateCase } from "@/app/lab-actions";
import type { LabCaseDetail } from "@/db/lab";
import { reasonFor } from "@/lib/asap";
import { formatDate, minToLabel } from "@/lib/dates";
import { ENCLOSURES, LAB_STATUS_LABEL, MATERIALS } from "@/lib/lab";
import { money, parseMoney } from "@/lib/money";
import { ALERT_CLASS } from "../case-list";
import { StatusDialog, type StatusKind } from "../status-dialogs";

type Detail = Omit<LabCaseDetail, "events" | "remakes" | "remakeOf" | "c"> & {
  c: Omit<LabCaseDetail["c"], "createdAt"> & { createdAt: string };
  events: (Omit<LabCaseDetail["events"][number], "at"> & { at: string })[];
  remakes: { id: number; status: string; remakeOfId: number | null }[];
  remakeOf: { id: number; status: string } | null;
};

const short = (d: string | null) => (d ? formatDate(d, { weekday: "short", month: "short", day: "numeric", year: undefined }) : "—");
const EVENT_LABEL: Record<string, string> = { created: "Case written up", sent: "Sent to the lab", received: "Checked in", seated: "Seated", cancelled: "Cancelled", reopened: "Reopened", due_changed: "Due date changed", remake: "Sent for a remake", note: "Note" };

export function CaseDetail({ d, labs, dentists, today, canEdit, canChart, canSeeCost }: { d: Detail; labs: { id: number; name: string }[]; dentists: { id: number; name: string }[]; today: string; canEdit: boolean; canChart: boolean; canSeeCost: boolean }) {
  const c = d.c;
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [status, setStatus] = useState<StatusKind | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [note, setNote] = useState("");
  const [pending, start] = useTransition();
  const plannedCount = d.items.filter((i) => i.status === "planned").length;
  const open = c.status !== "seated" && c.status !== "cancelled";
  const next: { kind: StatusKind; label: string } | null = c.status === "created" ? { kind: "send", label: "Mark sent" } : c.status === "sent" ? { kind: "receive", label: "Check in from the lab" } : c.status === "received" ? { kind: "seat", label: "Mark seated" } : null;

  const run = (fn: () => Promise<{ ok: true; id?: number } | { ok: false; error: string }>, ok: string, go?: (id: number) => string) =>
    start(async () => {
      const r = await fn();
      if (r.ok && go && r.id) router.push(go(r.id));
      setNotice(r.ok ? { ok: true, text: ok } : { ok: false, text: r.error });
    });

  function cancel() {
    const reason = window.prompt("Cancel this case? Reason (optional):");
    if (reason === null) return;
    run(() => cancelLabCase(c.id, reason), "Case cancelled.");
  }
  function remake() {
    const reason = window.prompt("What's wrong with it? This goes on the remake for the lab.");
    if (!reason?.trim()) return;
    run(() => remakeLabCase(c.id, reason), "Remake created.", (id) => `/lab-cases/${id}`);
  }

  return (
    <div className="mt-2">
      <div className="flex flex-wrap items-start gap-3">
        <div>
          <h1 className="text-[18px] font-semibold tracking-tight">{c.description}</h1>
          <p className="text-[12.5px] text-muted">
            Case #{c.id} · <Link className="hover:underline" href={`/patients/${c.patientId}?tab=lab`}>{d.patientName}</Link> #{d.chartNo} · {d.lab.name}
            {d.remakeOf && <> · remake of <Link className="underline" href={`/lab-cases/${d.remakeOf.id}`}>#{d.remakeOf.id}</Link></>}
          </p>
        </div>
        <div className="ml-auto flex flex-wrap gap-2">
          <Link className="btn btn-sm" href={`/lab-cases/${c.id}/slip`}>Print lab slip</Link>
          {canEdit && next && <button className="btn btn-primary btn-sm" onClick={() => setStatus(next.kind)}>{next.label}</button>}
          {canEdit && (c.status === "sent" || c.status === "received" || c.status === "seated") && <button className="btn btn-sm" disabled={pending} onClick={remake}>Remake</button>}
          {canEdit && open && <button className="btn btn-sm" disabled={pending} onClick={cancel}>Cancel case</button>}
          {canEdit && c.status === "cancelled" && <button className="btn btn-sm" disabled={pending} onClick={() => run(() => reopenLabCase(c.id), "Case reopened.")}>Reopen</button>}
        </div>
      </div>

      <div className={`mt-3 rounded-md border px-3 py-2 text-[13px] ${d.alert?.level === "danger" ? "border-danger/30 bg-danger-soft" : d.alert?.level === "warn" ? "border-warn/40" : "border-line bg-panel"}`}>
        <span className="font-semibold">{LAB_STATUS_LABEL[c.status]}</span>
        {d.alert && <span className={`ml-2 ${ALERT_CLASS[d.alert.level]}`}>{d.alert.text}</span>}
        {c.status === "seated" && <span className="ml-2 text-muted">on {short(c.seatedOn)}</span>}
        {c.status === "cancelled" && <span className="ml-2 text-muted">on {short(c.cancelledOn)}</span>}
        {c.status === "received" && !d.seat && canEdit && (
          <Link className="btn btn-sm ml-3" href={`/schedule?date=${today}&book=${c.patientId}&tx=1`}>Book the seat visit</Link>
        )}
      </div>
      {notice && (
        <div className={`mt-3 rounded-md border px-3 py-2 text-[13px] ${notice.ok ? "border-accent/30 bg-accent-soft text-accent" : "border-danger/30 bg-danger-soft text-danger"}`}>
          {notice.text} <button className="ml-2 underline" onClick={() => setNotice(null)}>dismiss</button>
        </div>
      )}

      <div className="mt-4 grid gap-4 lg:grid-cols-[3fr_2fr]">
        <div className="flex flex-col gap-4">
          {editing ? (
            <EditForm d={d} labs={labs} dentists={dentists} canSeeCost={canSeeCost} onDone={() => setEditing(false)} />
          ) : (
            <div className="card p-4 text-[13px]">
              <div className="flex items-center">
                <h2 className="text-[13px] font-semibold">Prescription</h2>
                {canEdit && c.status !== "cancelled" && <button className="ml-auto text-xs text-accent underline" onClick={() => setEditing(true)}>Edit</button>}
              </div>
              <dl className="mt-2 grid grid-cols-[130px_1fr] gap-x-3 gap-y-1.5">
                <dt className="text-muted">Dentist</dt><dd>{dentists.find((x) => x.id === c.providerId)?.name ?? "—"}</dd>
                <dt className="text-muted">Material</dt><dd>{c.material ?? "—"}</dd>
                <dt className="text-muted">Shade</dt><dd>{c.shade ?? "—"}</dd>
                <dt className="text-muted">Enclosed</dt><dd>{c.enclosures.length ? c.enclosures.join(", ") : "—"}</dd>
                <dt className="text-muted">Instructions</dt><dd className="whitespace-pre-wrap">{c.instructions ?? "—"}</dd>
                {c.remakeReason && (<><dt className="text-muted">Remake because</dt><dd>{c.remakeReason}</dd></>)}
              </dl>
              <h3 className="mt-4 text-[12px] font-semibold">Dates</h3>
              <dl className="mt-1 grid grid-cols-[130px_1fr] gap-x-3 gap-y-1.5">
                <dt className="text-muted">Sent</dt><dd>{short(c.sentOn)}{c.shipping ? <span className="text-muted"> · {c.shipping}</span> : ""}</dd>
                <dt className="text-muted">Due back</dt><dd>{short(c.dueOn)} <span className="text-muted">({d.turnaround} working days)</span></dd>
                <dt className="text-muted">Received</dt><dd>{short(c.receivedOn)}{c.receiveNote ? <span className="text-muted"> · {c.receiveNote}</span> : ""}</dd>
                <dt className="text-muted">Seat visit</dt>
                <dd>
                  {d.seat ? (
                    <Link className="hover:underline" href={`/schedule?date=${d.seat.date}&appt=${d.seat.id}`}>{short(d.seat.date)} {minToLabel(d.seat.startMin)}</Link>
                  ) : "None booked"}
                  {d.seat && !d.seat.explicit && <span className="text-muted"> (where its procedures are booked)</span>}
                </dd>
                <dt className="text-muted">Lab&apos;s case #</dt><dd>{c.labCaseNo ?? "—"}</dd>
                {canSeeCost && (<><dt className="text-muted">Lab fee</dt><dd>{c.costCents != null ? money(c.costCents) : "—"}{c.invoiceNo ? <span className="text-muted"> · invoice {c.invoiceNo}</span> : ""}</dd></>)}
              </dl>
            </div>
          )}

          <div className="card overflow-hidden">
            <div className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Procedures</div>
            {d.items.length ? (
              <table className="table">
                <tbody>
                  {d.items.map((i) => (
                    <tr key={i.chartEntryId}>
                      <td>{reasonFor([i])}</td>
                      <td className="text-muted">{i.code} · {i.description}</td>
                      <td className={i.status === "completed" ? "text-accent" : "text-muted"}>{i.status}</td>
                      <td className="text-right">{money(i.feeCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="px-4 py-3 text-[12.5px] text-muted">Not tied to charted procedures.</p>
            )}
          </div>
        </div>

        <div className="card h-fit p-4 text-[13px]">
          <h2 className="text-[13px] font-semibold">History</h2>
          {d.remakes.length > 0 && (
            <p className="mt-1 text-[12px]">Remade as {d.remakes.map((r, i) => <span key={r.id}>{i ? ", " : ""}<Link className="underline" href={`/lab-cases/${r.id}`}>#{r.id}</Link> ({LAB_STATUS_LABEL[r.status as keyof typeof LAB_STATUS_LABEL]})</span>)}</p>
          )}
          {canEdit && (
            <div className="mt-2 flex gap-2">
              <input className="input py-1 text-[12.5px]" placeholder="Add a note: called the lab, rush requested…" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
              <button className="btn btn-sm" disabled={pending || !note.trim()} onClick={() => { run(() => addCaseNote(c.id, note), "Note added."); setNote(""); }}>Add</button>
            </div>
          )}
          <ol className="mt-3 space-y-2.5">
            {d.events.map((e) => (
              <li key={e.id} className="border-l-2 border-line pl-3">
                <div className="font-medium">{EVENT_LABEL[e.kind] ?? e.kind}</div>
                {e.note && <div className="text-[12.5px]">{e.note}</div>}
                <div className="text-[11px] text-muted">{new Date(e.at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}{e.user ? ` · ${e.user}` : ""}</div>
              </li>
            ))}
          </ol>
        </div>
      </div>

      {status && (
        <StatusDialog
          kind={status}
          c={{ id: c.id, description: c.description, patientName: d.patientName, labName: d.lab.name, dueOn: c.dueOn, turnaround: d.turnaround, plannedCount }}
          today={today}
          closed={d.closed}
          canChart={canChart}
          onClose={() => setStatus(null)}
          onDone={(n) => {
            setNotice({ ok: true, text: `${status === "send" ? "Marked sent" : status === "receive" ? "Checked in" : "Marked seated"}.${n ? ` ${n}` : ""}` });
            setStatus(null);
          }}
        />
      )}
    </div>
  );
}

function EditForm({ d, labs, dentists, canSeeCost, onDone }: { d: Detail; labs: { id: number; name: string }[]; dentists: { id: number; name: string }[]; canSeeCost: boolean; onDone: () => void }) {
  const c = d.c;
  const [f, setF] = useState({
    labId: c.labId,
    providerId: c.providerId,
    description: c.description,
    shade: c.shade ?? "",
    material: c.material ?? "",
    enclosures: c.enclosures,
    instructions: c.instructions ?? "",
    seatAppointmentId: c.seatAppointmentId,
    dueOn: c.dueOn ?? "",
    labCaseNo: c.labCaseNo ?? "",
    shipping: c.shipping ?? "",
    cost: c.costCents != null ? (c.costCents / 100).toFixed(2) : "",
    invoiceNo: c.invoiceNo ?? "",
  });
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((cur) => ({ ...cur, [k]: v }));

  function save() {
    const costCents = f.cost.trim() ? parseMoney(f.cost) : null;
    if (f.cost.trim() && costCents == null) return setError("That lab fee doesn't look like an amount");
    start(async () => {
      const r = await updateCase(c.id, {
        labId: f.labId,
        providerId: f.providerId,
        description: f.description,
        shade: f.shade,
        material: f.material,
        enclosures: f.enclosures as (typeof ENCLOSURES)[number][],
        instructions: f.instructions,
        seatAppointmentId: f.seatAppointmentId,
        dueOn: f.dueOn || null,
        labCaseNo: f.labCaseNo,
        shipping: f.shipping,
        costCents: canSeeCost ? costCents : c.costCents,
        invoiceNo: canSeeCost ? f.invoiceNo : c.invoiceNo,
      });
      if (r.ok) onDone();
      else setError(r.error);
    });
  }

  return (
    <div className="card p-4 text-[13px]">
      <h2 className="text-[13px] font-semibold">Edit case</h2>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1">
          <span className="label">Lab</span>
          <select className="input" value={f.labId} disabled={c.status !== "created"} onChange={(e) => set("labId", Number(e.target.value))}>
            {labs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="label">Dentist</span>
          <select className="input" value={f.providerId ?? ""} onChange={(e) => set("providerId", e.target.value ? Number(e.target.value) : null)}>
            <option value="">—</option>
            {dentists.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        </label>
        <label className="col-span-2 flex flex-col gap-1">
          <span className="label">Description</span>
          <input className="input" value={f.description} maxLength={200} onChange={(e) => set("description", e.target.value)} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="label">Material</span>
          <input className="input" list="lab-materials-edit" value={f.material} onChange={(e) => set("material", e.target.value)} />
          <datalist id="lab-materials-edit">{MATERIALS.map((m) => <option key={m} value={m} />)}</datalist>
        </label>
        <label className="flex flex-col gap-1">
          <span className="label">Shade</span>
          <input className="input" value={f.shade} onChange={(e) => set("shade", e.target.value)} />
        </label>
        <div className="col-span-2">
          <div className="label">Enclosed</div>
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-[12.5px]">
            {ENCLOSURES.map((x) => (
              <label key={x} className="flex items-center gap-1">
                <input type="checkbox" checked={f.enclosures.includes(x)} onChange={(e) => set("enclosures", e.target.checked ? [...f.enclosures, x] : f.enclosures.filter((y) => y !== x))} />
                {x}
              </label>
            ))}
          </div>
        </div>
        <label className="col-span-2 flex flex-col gap-1">
          <span className="label">Instructions</span>
          <textarea className="input min-h-16" value={f.instructions} onChange={(e) => set("instructions", e.target.value)} />
        </label>
        <label className="col-span-2 flex flex-col gap-1">
          <span className="label">Seat visit</span>
          <select className="input" value={f.seatAppointmentId ?? ""} onChange={(e) => set("seatAppointmentId", e.target.value ? Number(e.target.value) : null)}>
            <option value="">The visit its procedures are booked on</option>
            {d.upcoming.map((a) => <option key={a.id} value={a.id}>{short(a.date)} {minToLabel(a.startMin)}{a.reason ? ` · ${a.reason}` : ""}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="label">Due back</span>
          <input type="date" className="input" value={f.dueOn} onChange={(e) => set("dueOn", e.target.value)} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="label">Lab&apos;s case #</span>
          <input className="input" value={f.labCaseNo} onChange={(e) => set("labCaseNo", e.target.value)} />
        </label>
        <label className="col-span-2 flex flex-col gap-1">
          <span className="label">Courier / tracking</span>
          <input className="input" value={f.shipping} onChange={(e) => set("shipping", e.target.value)} />
        </label>
        {canSeeCost && (
          <>
            <label className="flex flex-col gap-1">
              <span className="label">Lab fee</span>
              <input className="input" inputMode="decimal" value={f.cost} onChange={(e) => set("cost", e.target.value)} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="label">Invoice #</span>
              <input className="input" value={f.invoiceNo} onChange={(e) => set("invoiceNo", e.target.value)} />
            </label>
          </>
        )}
      </div>
      {error && <p className="mt-3 text-danger">{error}</p>}
      <div className="mt-3 flex gap-2">
        <button className="btn btn-primary btn-sm" disabled={pending} onClick={save}>Save</button>
        <button className="btn btn-sm" onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}
