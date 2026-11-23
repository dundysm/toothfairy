"use client";

import { useEffect, useState, useTransition } from "react";
import { findPatients } from "@/app/actions";
import { caseFormData, createCase, type CaseFormData } from "@/app/lab-actions";
import { reasonFor } from "@/lib/asap";
import { formatDate, minToLabel } from "@/lib/dates";
import { addWorkingDays, ENCLOSURES, labAlert, MATERIALS, turnaroundFor } from "@/lib/lab";

export type LabOption = { id: number; name: string; turnaroundDays: number; turnarounds: Record<string, number>; active: boolean };
type Hit = Awaited<ReturnType<typeof findPatients>>[number];

const short = (d: string) => formatDate(d, { weekday: "short", month: "short", day: "numeric", year: undefined });

/** Write up a lab case: which procedures, which lab, the prescription, and (optionally) send it now. */
export function LabCaseForm(props: {
  patient: { id: number; name: string } | null;
  labs: LabOption[];
  dentists: { id: number; name: string }[];
  defaultProviderId: number | null;
  closed: string[];
  today: string;
  onClose: () => void;
  onCreated: (id: number) => void;
}) {
  const { labs, today, closed } = props;
  const active = labs.filter((l) => l.active);
  const [patient, setPatient] = useState(props.patient);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [data, setData] = useState<CaseFormData | null>(null);
  const [labId, setLabId] = useState<number | null>(active[0]?.id ?? null);
  const [providerId, setProviderId] = useState<number | null>(props.defaultProviderId ?? props.dentists[0]?.id ?? null);
  const [picked, setPicked] = useState<number[]>([]);
  const [desc, setDesc] = useState<string | null>(null); // null = from the procedures
  const [shade, setShade] = useState("");
  const [material, setMaterial] = useState("");
  const [enclosures, setEnclosures] = useState<string[]>(["Digital scan", "Bite registration"]);
  const [instructions, setInstructions] = useState("");
  const [seatId, setSeatId] = useState<number | null>(null); // null = the visit the procedures are booked on
  const [send, setSend] = useState(false);
  const [sentOn, setSentOn] = useState(today);
  const [due, setDue] = useState<string | null>(null); // null = from the lab's turnaround
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    if (patient || q.trim().length < 2) return;
    let live = true;
    const t = setTimeout(() => findPatients(q).then((r) => live && setHits(r)), 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, patient]);

  useEffect(() => {
    if (!patient) return;
    let live = true;
    caseFormData(patient.id).then((d) => {
      if (!live) return;
      setData(d);
      // the first open phase's procedures that aren't on a case yet
      const free = d.planned.filter((p) => p.onCaseId == null);
      const phase = free[0]?.phase;
      setPicked(free.filter((p) => p.phase === phase && /^D(2[5-7]|62|65|67|5[0-9]|9940)/.test(p.code)).map((p) => p.id));
    });
    return () => {
      live = false;
    };
  }, [patient]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props]);

  const lab = labs.find((l) => l.id === labId);
  const chosen = (data?.planned ?? []).filter((p) => picked.includes(p.id));
  const turnaround = lab ? turnaroundFor(lab, chosen.map((c) => c.code)) : 0;
  const autoDue = lab ? addWorkingDays(sentOn, turnaround, closed) : null;
  const dueOn = due ?? autoDue;
  const autoDesc = [material.trim(), reasonFor(chosen)].filter(Boolean).join(" ");
  const description = desc ?? autoDesc;
  const derivedSeat = data?.upcoming.find((a) => chosen.some((c) => c.scheduledApptId === a.id)) ?? null;
  const seat = seatId ? (data?.upcoming.find((a) => a.id === seatId) ?? null) : derivedSeat;
  const preview = lab ? labAlert({ status: send ? "sent" : "created", sentOn: send ? sentOn : null, dueOn: send ? dueOn : null, receivedOn: null }, { today, seatDate: seat?.date ?? null, turnaround, closed, label: short }) : null;

  function save() {
    if (!patient || !labId) return;
    start(async () => {
      const r = await createCase({
        patientId: patient.id,
        labId,
        providerId,
        entryIds: picked,
        description,
        shade,
        material,
        enclosures: enclosures as (typeof ENCLOSURES)[number][],
        instructions,
        seatAppointmentId: seatId,
        send,
        sentOn: send ? sentOn : null,
        dueOn: send ? dueOn : null,
      });
      if (r.ok && r.id) props.onCreated(r.id);
      else if (!r.ok) setError(r.error);
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-auto bg-black/30 py-10" onMouseDown={props.onClose}>
      <div onMouseDown={(e) => e.stopPropagation()} className="card w-[680px] p-5 shadow-xl">
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-[15px] font-semibold">New lab case</h2>
            {patient && <p className="text-xs text-muted">{patient.name}</p>}
          </div>
          <button className="text-muted hover:text-ink" onClick={props.onClose} aria-label="Close">✕</button>
        </div>

        {!patient ? (
          <div className="mt-3">
            <input className="input" autoFocus placeholder="Find the patient: name, chart # or phone" value={q} onChange={(e) => setQ(e.target.value)} />
            <ul className="mt-2 divide-y divide-line">
              {hits.map((h) => (
                <li key={h.id}>
                  <button className="w-full px-1 py-1.5 text-left text-[13px] hover:bg-bg" onClick={() => setPatient({ id: h.id, name: `${h.firstName} ${h.lastName}` })}>
                    {h.firstName} {h.lastName} <span className="text-muted">#{h.chartNo}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : !active.length ? (
          <p className="mt-4 text-[13px] text-muted">Add a lab first (Lab cases → Labs).</p>
        ) : (
          <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 text-[13px]">
            <label className="flex flex-col gap-1">
              <span className="label">Lab</span>
              <select className="input" value={labId ?? ""} onChange={(e) => { setLabId(Number(e.target.value)); setDue(null); }}>
                {active.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="label">Dentist</span>
              <select className="input" value={providerId ?? ""} onChange={(e) => setProviderId(e.target.value ? Number(e.target.value) : null)}>
                <option value="">—</option>
                {props.dentists.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </label>

            <div className="col-span-2">
              <div className="label">Procedures</div>
              {!data ? (
                <p className="text-[12px] text-muted">Loading…</p>
              ) : !data.planned.length ? (
                <p className="text-[12px] text-muted">No planned treatment. You can still write up a case (a night guard, a repair) and describe it below.</p>
              ) : (
                <ul className="max-h-40 space-y-0.5 overflow-auto rounded-md border border-line p-2 text-[12.5px]">
                  {data.planned.map((p) => (
                    <li key={p.id}>
                      <label className={`flex items-center gap-2 ${p.onCaseId ? "text-muted" : ""}`}>
                        <input type="checkbox" disabled={p.onCaseId != null} checked={picked.includes(p.id)} onChange={(e) => { setPicked((cur) => (e.target.checked ? [...cur, p.id] : cur.filter((x) => x !== p.id))); setDue(null); }} />
                        <span className="flex-1">{reasonFor([p])} <span className="text-muted">· {p.code} · phase {p.phase}</span></span>
                        <span className="text-muted">{p.onCaseId ? `on case #${p.onCaseId}` : p.scheduledDate ? `booked ${short(p.scheduledDate)}` : ""}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <label className="col-span-2 flex flex-col gap-1">
              <span className="label">Description</span>
              <input className="input" value={description} placeholder="e.g. Zirconia crown #30" maxLength={200} onChange={(e) => setDesc(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="label">Material</span>
              <input className="input" list="lab-materials" value={material} maxLength={80} onChange={(e) => setMaterial(e.target.value)} />
              <datalist id="lab-materials">{MATERIALS.map((m) => <option key={m} value={m} />)}</datalist>
            </label>
            <label className="flex flex-col gap-1">
              <span className="label">Shade</span>
              <input className="input" value={shade} placeholder="e.g. A2" maxLength={40} onChange={(e) => setShade(e.target.value)} />
            </label>
            <div className="col-span-2">
              <div className="label">Enclosed</div>
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-[12.5px]">
                {ENCLOSURES.map((x) => (
                  <label key={x} className="flex items-center gap-1">
                    <input type="checkbox" checked={enclosures.includes(x)} onChange={(e) => setEnclosures((cur) => (e.target.checked ? [...cur, x] : cur.filter((y) => y !== x)))} />
                    {x}
                  </label>
                ))}
              </div>
            </div>
            <label className="col-span-2 flex flex-col gap-1">
              <span className="label">Instructions to the lab</span>
              <textarea className="input min-h-16" value={instructions} maxLength={2000} placeholder="Margins, contacts, occlusion, stain, anything special" onChange={(e) => setInstructions(e.target.value)} />
            </label>

            <label className="col-span-2 flex flex-col gap-1">
              <span className="label">Seat visit</span>
              <select className="input" value={seatId ?? ""} onChange={(e) => setSeatId(e.target.value ? Number(e.target.value) : null)}>
                <option value="">{derivedSeat ? `The procedures' visit: ${short(derivedSeat.date)} ${minToLabel(derivedSeat.startMin)}` : "None booked yet"}</option>
                {(data?.upcoming ?? []).map((a) => <option key={a.id} value={a.id}>{short(a.date)} {minToLabel(a.startMin)}{a.reason ? ` · ${a.reason}` : ""}</option>)}
              </select>
            </label>

            <div className="col-span-2 rounded-md border border-line p-2.5">
              <label className="flex items-center gap-2 font-medium">
                <input type="checkbox" checked={send} onChange={(e) => setSend(e.target.checked)} /> Sending it now
              </label>
              {send && (
                <div className="mt-2 flex flex-wrap items-end gap-3">
                  <label className="flex flex-col gap-1">
                    <span className="label">Sent</span>
                    <input type="date" className="input" value={sentOn} max={today} onChange={(e) => { setSentOn(e.target.value); setDue(null); }} />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="label">Due back</span>
                    <input type="date" className="input" value={dueOn ?? ""} min={sentOn} onChange={(e) => setDue(e.target.value || null)} />
                  </label>
                  <span className="pb-2 text-[12px] text-muted">{lab?.name}: {turnaround} working days</span>
                </div>
              )}
              {preview && <p className={`mt-2 text-[12px] ${preview.level === "danger" ? "text-danger" : preview.level === "warn" ? "text-warn" : "text-muted"}`}>{preview.text}</p>}
            </div>
          </div>
        )}

        {error && <p className="mt-3 text-[13px] text-danger">{error}</p>}
        {patient && active.length > 0 && (
          <div className="mt-4 flex justify-end gap-2">
            <button className="btn btn-sm" onClick={props.onClose}>Cancel</button>
            <button className="btn btn-primary btn-sm" disabled={pending || !description.trim() || !labId} onClick={save}>{send ? "Create and mark sent" : "Create case"}</button>
          </div>
        )}
      </div>
    </div>
  );
}
