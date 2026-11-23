"use client";

import { useEffect, useState, useTransition } from "react";
import { findPatients } from "@/app/actions";
import { findTimes, nextPhase } from "@/app/find-time-actions";
import { DAY_NAMES } from "@/lib/availability";
import { addDays, formatDate, minToLabel } from "@/lib/dates";
import { TIME_WINDOWS, type Opening } from "@/lib/find-time";

type Prov = { id: number; abbr: string; name: string; kind: string };
type Who = "dentist" | "hygienist" | "any" | `p:${number}`;
type Hit = Awaited<ReturnType<typeof findPatients>>[number];
export type FindPick = { opening: Opening; durationMin: number; patientId: number | null; treatment: boolean };

const LENGTHS = [10, 20, 30, 40, 45, 50, 60, 70, 80, 90, 100, 120, 150, 180, 240];
const day = (d: string) => formatDate(d, { weekday: "short", month: "short", day: "numeric", year: undefined });

/**
 * Search for the next open times: length, who, which chair, which days and
 * time of day. Results are the first few openings on each of the next days
 * that have any; picking one opens the booking form there.
 */
export function FindTimeDialog(props: {
  providers: Prov[];
  operatories: { id: number; name: string }[];
  today: string;
  preset: { patient: { id: number; name: string } | null; durationMin?: number | null; providerId?: number | null; treatment?: boolean; who?: "dentist" | "hygienist"; fromDate?: string };
  onPick: (p: FindPick) => void;
  onClose: () => void;
}) {
  const { providers, operatories, today, preset } = props;
  const [patient, setPatient] = useState(preset.patient);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [durationMin, setDurationMin] = useState(preset.durationMin ?? 60);
  const [who, setWho] = useState<Who>(preset.providerId ? `p:${preset.providerId}` : (preset.who ?? "dentist"));
  const [operatoryId, setOperatoryId] = useState<number | null>(null);
  const [weekdays, setWeekdays] = useState<number[]>([]);
  const [timeOfDay, setTimeOfDay] = useState<keyof typeof TIME_WINDOWS>("any");
  const [fromDate, setFromDate] = useState(preset.fromDate ?? today);
  const [treatment, setTreatment] = useState(!!preset.treatment);
  const [results, setResults] = useState<Opening[] | null>(null);
  const [searchedTo, setSearchedTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const query = (from: string) => ({
    durationMin,
    who: who.startsWith("p:") ? { kind: "provider" as const, id: Number(who.slice(2)) } : { kind: who as "dentist" | "hygienist" | "any" },
    operatoryId,
    weekdays,
    window: timeOfDay as string,
    fromDate: from,
    patientId: patient?.id ?? null,
    preferProviderId: null,
  });
  const key = JSON.stringify(query(fromDate));

  // search again whenever the question changes
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      findTimes(query(fromDate)).then((r) => {
        if (!live) return;
        if (r.ok) {
          setResults(r.openings);
          setSearchedTo(r.searchedTo);
          setError(null);
        } else setError(r.error);
      });
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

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
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props]);

  // from the unscheduled treatment list: length and dentist from the next planned phase
  const presetPatientId = preset.patient?.id ?? null;
  const autoPlanned = !!preset.treatment && presetPatientId != null && !preset.durationMin;
  useEffect(() => {
    if (!autoPlanned || presetPatientId == null) return;
    let live = true;
    nextPhase(presetPatientId).then((r) => {
      if (!live || !r) return;
      setDurationMin(r.minutes);
      if (r.providerId) setWho(`p:${r.providerId}`);
    });
    return () => {
      live = false;
    };
  }, [autoPlanned, presetPatientId]);

  function applyPlanned() {
    if (!patient) return;
    start(async () => {
      const r = await nextPhase(patient.id);
      if (!r) return setError("No planned treatment for this patient");
      setDurationMin(r.minutes);
      if (r.providerId) setWho(`p:${r.providerId}`);
      setTreatment(true);
    });
  }
  function more() {
    if (!searchedTo) return;
    start(async () => {
      const r = await findTimes(query(addDays(searchedTo, 1)));
      if (r.ok) {
        setResults((cur) => [...(cur ?? []), ...r.openings]);
        setSearchedTo(r.searchedTo);
      } else setError(r.error);
    });
  }

  const byDate = new Map<string, Opening[]>();
  for (const o of results ?? []) byDate.set(o.date, [...(byDate.get(o.date) ?? []), o]);
  const prov = (id: number) => providers.find((p) => p.id === id);
  const chair = (id: number) => operatories.find((o) => o.id === id)?.name ?? "?";

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-auto bg-black/30 py-10" onMouseDown={props.onClose}>
      <div onMouseDown={(e) => e.stopPropagation()} className="card w-[760px] p-5 text-[13px] shadow-xl">
        <div className="flex items-start justify-between">
          <h2 className="text-[15px] font-semibold">Find a time</h2>
          <button className="text-muted hover:text-ink" onClick={props.onClose} aria-label="Close">✕</button>
        </div>

        <div className="mt-3 grid grid-cols-6 gap-3">
          <div className="col-span-3">
            <span className="label">Patient (optional)</span>
            {patient ? (
              <div className="flex items-center gap-2 py-1.5">
                <span className="font-medium">{patient.name}</span>
                <button className="text-xs text-accent underline" onClick={() => { setPatient(null); setTreatment(false); }}>change</button>
                <button className="ml-auto text-xs text-accent underline" disabled={pending} onClick={applyPlanned}>Use next planned treatment</button>
              </div>
            ) : (
              <div className="relative">
                <input className="input" placeholder="Name, chart # or phone" value={q} onChange={(e) => setQ(e.target.value)} />
                {hits.length > 0 && q.trim().length >= 2 && (
                  <ul className="absolute z-10 mt-1 w-full divide-y divide-line rounded-md border border-line bg-panel shadow">
                    {hits.slice(0, 6).map((h) => (
                      <li key={h.id}>
                        <button className="w-full px-2 py-1 text-left hover:bg-bg" onClick={() => { setPatient({ id: h.id, name: `${h.firstName} ${h.lastName}` }); setQ(""); setHits([]); }}>
                          {h.firstName} {h.lastName} <span className="text-muted">#{h.chartNo}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
          <label className="col-span-1 flex flex-col gap-1">
            <span className="label">Length</span>
            <select className="input" value={durationMin} onChange={(e) => setDurationMin(Number(e.target.value))}>
              {[...new Set([...LENGTHS, durationMin])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{m} min</option>)}
            </select>
          </label>
          <label className="col-span-2 flex flex-col gap-1">
            <span className="label">With</span>
            <select className="input" value={who} onChange={(e) => setWho(e.target.value as Who)}>
              <option value="dentist">Any dentist</option>
              <option value="hygienist">Any hygienist</option>
              <option value="any">Anyone</option>
              {providers.filter((p) => p.kind !== "assistant").map((p) => <option key={p.id} value={`p:${p.id}`}>{p.abbr} · {p.name}</option>)}
            </select>
          </label>
          <label className="col-span-2 flex flex-col gap-1">
            <span className="label">Chair</span>
            <select className="input" value={operatoryId ?? ""} onChange={(e) => setOperatoryId(Number(e.target.value) || null)}>
              <option value="">Any chair</option>
              {operatories.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
          </label>
          <label className="col-span-2 flex flex-col gap-1">
            <span className="label">Time of day</span>
            <select className="input" value={timeOfDay} onChange={(e) => setTimeOfDay(e.target.value)}>
              {Object.entries(TIME_WINDOWS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>
          </label>
          <label className="col-span-2 flex flex-col gap-1">
            <span className="label">Starting</span>
            <input type="date" className="input" value={fromDate} min={today} onChange={(e) => setFromDate(e.target.value || today)} />
          </label>
          <div className="col-span-6">
            <span className="label">Days (none = any)</span>
            <div className="flex flex-wrap gap-1">
              {[1, 2, 3, 4, 5, 6].map((d) => (
                <button key={d} type="button" aria-pressed={weekdays.includes(d)} className={`rounded border px-2 py-0.5 text-[12px] ${weekdays.includes(d) ? "border-accent bg-accent text-white" : "border-line"}`} onClick={() => setWeekdays((cur) => (cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d]))}>
                  {DAY_NAMES[d].slice(0, 3)}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="mt-4 max-h-[45vh] overflow-auto rounded-md border border-line">
          {error ? (
            <p className="p-3 text-danger">{error}</p>
          ) : !results ? (
            <p className="p-3 text-muted">Searching…</p>
          ) : !results.length ? (
            <p className="p-3 text-muted">No {durationMin}-minute opening in the next four months with these choices. Try another provider, chair or time of day.</p>
          ) : (
            [...byDate.entries()].map(([date, list]) => (
              <div key={date} className="border-b border-line last:border-0">
                <div className="bg-bg/70 px-3 py-1 text-[11.5px] font-semibold">{day(date)}{date === today ? " (today)" : ""}</div>
                <ul>
                  {list.map((o) => (
                    <li key={`${o.providerId}-${o.operatoryId}-${o.startMin}`} className="flex items-center gap-3 px-3 py-1.5">
                      <span className="w-20 font-medium">{minToLabel(o.startMin)}</span>
                      <span className="flex-1 text-muted">
                        {prov(o.providerId)?.abbr} · {chair(o.operatoryId)} · open until {minToLabel(o.freeUntil)}
                        {o.latestStart > o.startMin ? ` (start by ${minToLabel(o.latestStart)})` : ""}
                      </span>
                      <button className="btn btn-primary btn-sm" onClick={() => props.onPick({ opening: o, durationMin, patientId: patient?.id ?? null, treatment })}>Book</button>
                    </li>
                  ))}
                </ul>
              </div>
            ))
          )}
        </div>
        {results && results.length > 0 && (
          <div className="mt-2 flex items-center text-[12px] text-muted">
            <span>Showing {byDate.size} day{byDate.size === 1 ? "" : "s"} with openings, through {searchedTo ? day(searchedTo) : ""}.</span>
            <button className="btn btn-sm ml-auto" disabled={pending} onClick={more}>Later dates</button>
          </div>
        )}
      </div>
    </div>
  );
}
