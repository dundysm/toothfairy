"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { bookAppointment, findPatients } from "@/app/actions";
import { recallOptionsFor, type RecallOption } from "@/app/recall-actions";
import { formatDate, minToLabel } from "@/lib/dates";
import { providerAvailable, workingOn, type ProviderAvail } from "@/lib/availability";
import type { Prov } from "./schedule-board";
import { asapFitsAt, plannedTreatment } from "@/app/followup-actions";
import type { PlannedItem } from "@/db/followup";
import { minutesFor, reasonFor as procReason } from "@/lib/asap";
import { labNotBack, PlannedChecklist } from "./visit-extras";

type Hit = Awaited<ReturnType<typeof findPatients>>[number];
export type BookPatient = Pick<Hit, "id" | "chartNo" | "firstName" | "lastName" | "birthDate" | "phone">;

/**
 * Still booked as far as a visit on `date` goes: the visit happening today doesn't count when
 * booking the next one (booking the next cleaning before the patient leaves).
 */
const stillBooked = (o: RecallOption, date: string) => o.booked && !(o.bookedIsToday && o.bookedDate != null && date > o.bookedDate);

/** Main recall's reason, plus any ride-along recalls (x-rays) that will be due by the visit. */
function reasonFor(opts: RecallOption[], typeId: number | null, date: string) {
  const main = opts.find((o) => o.typeId === typeId);
  if (!main) return null;
  const extras = opts.filter((o) => o.typeId !== typeId && !o.remind && o.due <= date && !stillBooked(o, date) && o.reason).map((o) => o.reason!);
  return [main.reason ?? main.name, ...extras].join(", ");
}

export function BookDialog(props: {
  date: string;
  operatory: { id: number; name: string };
  operatories?: { id: number; name: string }[];
  avail?: Record<number, ProviderAvail>;
  defaultProviderId?: number;
  startMin: number;
  durationMin?: number; // e.g. from Find a time
  slotMin: number;
  opensMin: number;
  closesMin: number;
  providers: Prov[];
  recallTypes: { id: number; name: string }[];
  preset?: { patient: BookPatient; recallTypeId: number | null } | null;
  onClose: () => void;
  onBooked?: () => void;
  treatmentFirst?: boolean; // booking from the unscheduled treatment list: pre-pick the next phase
  onFill?: () => void; // switch to filling this time from the ASAP list
}) {
  const { date, operatory, slotMin, opensMin, closesMin, providers, recallTypes, preset, onClose } = props;
  const avail = props.avail ?? {};
  const isHyg = /hyg/i.test(operatory.name);
  const free = (id: number, from: number, len: number) => !avail[id] || providerAvailable(avail[id], date, from, from + len).ok;
  // whoever usually works this chair and is in; else someone of the right kind who is in
  const defaultProv =
    providers.find((p) => p.id === props.defaultProviderId) ??
    providers.find((p) => avail[p.id]?.defaultOperatoryId === operatory.id && free(p.id, props.startMin, slotMin)) ??
    providers.find((p) => p.kind === (isHyg ? "hygienist" : "dentist") && free(p.id, props.startMin, slotMin)) ??
    providers.find((p) => p.kind === (isHyg ? "hygienist" : "dentist")) ??
    providers[0];

  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [patient, setPatient] = useState<BookPatient | null>(preset?.patient ?? null);
  const [providerId, setProviderId] = useState(defaultProv?.id ?? 0);
  const [operatoryId, setOperatoryId] = useState(operatory.id);
  const [startMin, setStartMin] = useState(props.startMin);
  const [durationMin, setDurationMin] = useState(props.durationMin ?? (isHyg ? 60 : 30));
  const [reason, setReason] = useState(isHyg && !preset ? "Recall: exam, prophy, BWX" : "");
  const [recallTypeId, setRecallTypeId] = useState<number | null>(preset?.recallTypeId ?? null);
  const [options, setOptions] = useState<RecallOption[]>([]);
  const [planned, setPlanned] = useState<PlannedItem[]>([]);
  const [picked, setPicked] = useState<number[]>([]);
  const [asap, setAsap] = useState(false);
  const [asapFits, setAsapFits] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => inputRef.current?.focus(), []);
  // is there someone on the ASAP list who could take this time instead?
  useEffect(() => {
    if (preset || !props.onFill) return;
    let live = true;
    asapFitsAt({ date, operatoryId: operatory.id, startMin: props.startMin }).then((r) => live && setAsapFits(r.fits.length));
    return () => {
      live = false;
    };
  }, [date, operatory.id, props.startMin, preset, props.onFill]);
  // their planned treatment (pre-picking the next phase when booking from the unscheduled list)
  useEffect(() => {
    if (!patient) return;
    let live = true;
    plannedTreatment(patient.id).then((items) => {
      if (!live) return;
      setPlanned(items);
      if (props.treatmentFirst) {
        const open = items.filter((i) => i.scheduledApptId == null);
        const phase = Math.min(...open.map((i) => i.phase));
        const next = open.filter((i) => i.phase === phase);
        if (next.length) {
          setPicked(next.map((i) => i.id));
          setDurationMin(minutesFor(next.map((i) => i.minutes), slotMin));
          setReason(procReason(next));
        }
      }
    });
    return () => {
      live = false;
    };
  }, [patient, props.treatmentFirst, slotMin]);

  const labWarn = labNotBack(planned.filter((i) => picked.includes(i.id)), date);

  function pick(ids: number[]) {
    setPicked(ids);
    const chosen = planned.filter((i) => ids.includes(i.id));
    if (chosen.length) {
      setDurationMin(minutesFor(chosen.map((i) => i.minutes), slotMin));
      setReason(procReason(chosen));
    }
  }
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

  // once a patient is chosen: load their recalls; pre-select the one being booked (or, in a hygiene chair, the most due)
  useEffect(() => {
    if (!patient) return;
    let live = true;
    recallOptionsFor(patient.id).then((opts) => {
      if (!live) return;
      setOptions(opts);
      const pick = preset?.recallTypeId ?? (isHyg ? (opts.find((o) => o.remind && !stillBooked(o, date))?.typeId ?? null) : null);
      setRecallTypeId(pick);
      const main = opts.find((o) => o.typeId === pick);
      if (main) {
        setDurationMin(main.minutes);
        setReason(reasonFor(opts, pick, date) ?? "");
      }
    });
    return () => {
      live = false;
    };
  }, [patient, preset?.recallTypeId, isHyg, date]);

  function chooseRecall(v: number | null) {
    setRecallTypeId(v);
    const main = options.find((o) => o.typeId === v);
    if (main) {
      setDurationMin(main.minutes);
      setReason(reasonFor(options, v, date) ?? reason);
    }
  }

  const times: number[] = [];
  for (let m = opensMin; m < closesMin; m += slotMin) times.push(m);
  const lengths = [...new Set([10, 20, 30, 40, 50, 60, 90, 120, 150, 180, durationMin])].sort((a, b) => a - b);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!patient) return setError("Pick a patient");
    start(async () => {
      const r = await bookAppointment({ patientId: patient.id, operatoryId, providerId, date, startMin, durationMin, reason, recallTypeId, entryIds: picked, asap });
      if (r.ok) {
        props.onBooked?.();
        onClose();
      } else setError(r.error);
    });
  }

  const chosen = options.find((o) => o.typeId === recallTypeId);
  const provCheck = avail[providerId] ? providerAvailable(avail[providerId], date, startMin, startMin + durationMin) : ({ ok: true } as const);
  const dayNote = (id: number) => {
    if (!avail[id]) return "";
    const w = workingOn(avail[id], date);
    if (!w.intervals.length) return w.off ? ` — off${w.off.reason ? ` (${w.off.reason})` : ""}` : " — not working";
    return w.off ? " — part day off" : "";
  };
  const chairs = props.operatories ?? [operatory];
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 pt-16" onMouseDown={onClose}>
      <form onSubmit={submit} onMouseDown={(e) => e.stopPropagation()} className="card max-h-[88vh] w-[480px] overflow-auto p-5 shadow-xl">
        <h2 className="text-[15px] font-semibold">New appointment</h2>
        {asapFits > 0 && !patient && (
          <button type="button" className="mt-2 w-full rounded-md border border-accent/30 bg-accent-soft px-2.5 py-1.5 text-left text-[12px] text-accent hover:underline" onClick={props.onFill}>
            {asapFits} patient{asapFits === 1 ? "" : "s"} on the ASAP list could take this time → fill from the ASAP list
          </button>
        )}
        <p className="text-xs text-muted">{chairs.find((o) => o.id === operatoryId)?.name} · {formatDate(date)}</p>

        <div className="mt-4">
          <label className="label" htmlFor="pt">Patient</label>
          {patient ? (
            <div className="flex items-center justify-between rounded-md border border-line px-2.5 py-1.5">
              <div>
                <div className="font-medium">{patient.lastName}, {patient.firstName}</div>
                <div className="text-xs text-muted">#{patient.chartNo} · {patient.birthDate ? formatDate(patient.birthDate) : "no DOB"} · {patient.phone ?? ""}</div>
              </div>
              <button type="button" className="text-xs text-accent underline" onClick={() => { setPatient(null); setQ(""); setHits([]); setOptions([]); setRecallTypeId(null); }}>change</button>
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
              {lengths.map((m) => <option key={m} value={m}>{m} min</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="pr">Provider</label>
            <select id="pr" className="input" value={providerId} onChange={(e) => setProviderId(Number(e.target.value))}>
              {providers.map((p) => <option key={p.id} value={p.id}>{p.abbr} · {p.name}{dayNote(p.id)}</option>)}
            </select>
          </div>
        </div>

        <div className="mt-3 grid grid-cols-[1fr_1.4fr] gap-3">
          <div>
            <label className="label" htmlFor="rc">For recall</label>
            <select id="rc" className="input" value={recallTypeId ?? ""} onChange={(e) => chooseRecall(e.target.value ? Number(e.target.value) : null)}>
              <option value="">Not a recall visit</option>
              {recallTypes.map((t) => {
                const o = options.find((x) => x.typeId === t.id);
                return <option key={t.id} value={t.id}>{t.name}{o ? ` · due ${formatDate(o.due, { year: undefined })}` : ""}</option>;
              })}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="re">Reason</label>
            <input id="re" className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Crown prep #30" />
          </div>
        </div>
        {!provCheck.ok && (
          <p className="mt-2 rounded-md bg-warn-soft px-2.5 py-1.5 text-[12px] text-warn">
            ⚠ {providers.find((p) => p.id === providerId)?.name} is {provCheck.reason} at this time. You can still book it.
          </p>
        )}
        {chairs.length > 1 && (
          <label className="mt-3 block">
            <span className="label">Chair</span>
            <select className="input" value={operatoryId} onChange={(e) => setOperatoryId(Number(e.target.value))}>
              {chairs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
          </label>
        )}
        {patient && planned.length > 0 && (
          <div className="mt-3">
            <span className="label">Planned treatment to do at this visit</span>
            <PlannedChecklist items={planned} selected={picked} onChange={pick} />
            {labWarn && <p className="mt-1.5 rounded-md bg-warn-soft px-2.5 py-1.5 text-[12px] text-warn">⚠ {labWarn}. Book the seat visit after the case is back.</p>}
          </div>
        )}
        <label className="mt-3 flex items-center gap-2 text-[12.5px]">
          <input type="checkbox" checked={asap} onChange={(e) => setAsap(e.target.checked)} />
          Wants an earlier time if one opens (ASAP list)
        </label>
        {chosen && stillBooked(chosen, date) && (
          <p className="mt-2 text-[12px] text-warn">
            {chosen.name} is already booked for this patient{chosen.bookedDate ? ` (${formatDate(chosen.bookedDate)})` : ""}.
          </p>
        )}

        {error && <p className="mt-3 text-[13px] text-danger">{error}</p>}

        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={pending || !patient}>{pending ? "Booking…" : "Book"}</button>
        </div>
      </form>
    </div>
  );
}
