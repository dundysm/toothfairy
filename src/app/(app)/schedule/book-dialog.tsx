"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { bookAppointment, findPatients } from "@/app/actions";
import { formatDate, minToLabel } from "@/lib/dates";
import type { Prov } from "./schedule-board";

type Hit = Awaited<ReturnType<typeof findPatients>>[number];

export function BookDialog(props: {
  date: string;
  operatory: { id: number; name: string };
  startMin: number;
  slotMin: number;
  opensMin: number;
  closesMin: number;
  providers: Prov[];
  onClose: () => void;
}) {
  const { date, operatory, slotMin, opensMin, closesMin, providers, onClose } = props;
  const isHyg = /hyg/i.test(operatory.name);
  const defaultProv = providers.find((p) => p.kind === (isHyg ? "hygienist" : "dentist")) ?? providers[0];

  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [patient, setPatient] = useState<Hit | null>(null);
  const [providerId, setProviderId] = useState(defaultProv?.id ?? 0);
  const [startMin, setStartMin] = useState(props.startMin);
  const [durationMin, setDurationMin] = useState(isHyg ? 60 : 30);
  const [reason, setReason] = useState(isHyg ? "Recall: exam, prophy, BWX" : "");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => inputRef.current?.focus(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (patient || q.trim().length < 2) return;
    let live = true;
    const t = setTimeout(async () => {
      const r = await findPatients(q);
      if (live) setHits(r);
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, patient]);

  const times: number[] = [];
  for (let m = opensMin; m < closesMin; m += slotMin) times.push(m);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!patient) return setError("Pick a patient");
    start(async () => {
      const r = await bookAppointment({ patientId: patient.id, operatoryId: operatory.id, providerId, date, startMin, durationMin, reason });
      if (r.ok) onClose();
      else setError(r.error);
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 pt-24" onMouseDown={onClose}>
      <form onSubmit={submit} onMouseDown={(e) => e.stopPropagation()} className="card w-[460px] p-5 shadow-xl">
        <h2 className="text-[15px] font-semibold">New appointment</h2>
        <p className="text-xs text-muted">{operatory.name} · {formatDate(date)}</p>

        <div className="mt-4">
          <label className="label" htmlFor="pt">Patient</label>
          {patient ? (
            <div className="flex items-center justify-between rounded-md border border-line px-2.5 py-1.5">
              <div>
                <div className="font-medium">{patient.lastName}, {patient.firstName}</div>
                <div className="text-xs text-muted">#{patient.chartNo} · {patient.birthDate ? formatDate(patient.birthDate) : "no DOB"} · {patient.phone ?? ""}</div>
              </div>
              <button type="button" className="text-xs text-accent underline" onClick={() => { setPatient(null); setQ(""); setHits([]); }}>change</button>
            </div>
          ) : (
            <div className="relative">
              <input id="pt" ref={inputRef} className="input" placeholder="Name, phone, chart # or DOB (YYYY-MM-DD)" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" />
              {hits.length > 0 && (
                <ul className="absolute z-10 mt-1 max-h-64 w-full overflow-auto rounded-md border border-line bg-panel shadow-lg">
                  {hits.map((h) => (
                    <li key={h.id}>
                      <button type="button" className="w-full px-2.5 py-1.5 text-left hover:bg-accent-soft" onClick={() => { setPatient(h); setHits([]); }}>
                        <span className="font-medium">{h.lastName}, {h.firstName}</span>
                        <span className="ml-2 text-xs text-muted">#{h.chartNo} · {h.birthDate ? formatDate(h.birthDate) : ""}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        <div className="mt-3 grid grid-cols-3 gap-3">
          <div>
            <label className="label" htmlFor="st">Start</label>
            <select id="st" className="input" value={startMin} onChange={(e) => setStartMin(Number(e.target.value))}>
              {times.map((m) => <option key={m} value={m}>{minToLabel(m)}</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="du">Length</label>
            <select id="du" className="input" value={durationMin} onChange={(e) => setDurationMin(Number(e.target.value))}>
              {[10, 20, 30, 40, 50, 60, 90, 120, 150, 180].map((m) => <option key={m} value={m}>{m} min</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="pr">Provider</label>
            <select id="pr" className="input" value={providerId} onChange={(e) => setProviderId(Number(e.target.value))}>
              {providers.map((p) => <option key={p.id} value={p.id}>{p.abbr} · {p.name}</option>)}
            </select>
          </div>
        </div>

        <div className="mt-3">
          <label className="label" htmlFor="re">Reason</label>
          <input id="re" className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Crown prep #30" />
        </div>

        {error && <p className="mt-3 text-[13px] text-danger">{error}</p>}

        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={pending || !patient}>{pending ? "Booking…" : "Book"}</button>
        </div>
      </form>
    </div>
  );
}
