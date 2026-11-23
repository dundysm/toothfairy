"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { moveAppointment, setAppointmentStatus } from "@/app/actions";
import type { DayAppointment } from "@/server/queries";
import { addDays, formatDate, minToLabel } from "@/lib/dates";
import { APPT_STATUS, NEXT_STATUS } from "@/lib/status";
import { BookDialog, type BookPatient } from "./book-dialog";
import { decideOnlineBooking } from "@/app/booking-actions";
import type { BookingSummary } from "@/server/booking";
import { bookedConflict, cleanHours, DEFAULT_HOURS, dayOfWeek, workingOn, type ProviderAvail, type WeekHours } from "@/lib/availability";
import { WeekGrid } from "./week-grid";
import { AsapSection, LabBadge, LabSection, NextHygiene, VisitTreatment, type VisitLabCase, type VisitProc } from "./visit-extras";
import { FillOpeningDialog } from "@/components/fill-opening";
import { reassignAppointment } from "@/app/schedule-actions";
import { FindTimeDialog, type FindPick } from "./find-time-dialog";
import { appointmentValues, goalPercent, shortMoney, summarize } from "@/lib/production";
import { money } from "@/lib/money";

type Op = { id: number; name: string };
export type Prov = { id: number; abbr: string; name: string; kind: string; color: string; goalCents?: number | null };

const ROW_PX = 16; // height of one slot

export function ScheduleBoard(props: {
  date: string;
  view: "day" | "week";
  weekStart: string;
  filter: string | null; // "prov:3" | "op:2" (week view)
  avail: Record<number, ProviderAvail>;
  office: { hours: WeekHours | null; closedDates: string[] };
  today: string;
  location: { name: string; opensMin: number; closesMin: number; slotMin: number };
  operatories: Op[];
  providers: Prov[];
  appointments: DayAppointment[];
  canEdit: boolean;
  recallTypes: { id: number; name: string }[];
  reminders: Record<number, { channel: string; direction: string; purpose: string; status: string; at: string; transport: string | null }[]>;
  timezone: string;
  online: Record<number, BookingSummary>;
  toReview: number;
  procedures: VisitProc[];
  asapCount: number;
  labCases: Record<number, VisitLabCase[]>;
  nextHygiene: Record<number, { next: { date: string; startMin: number | null } | null; book: { recallTypeId: number; date: string } | null }>;
  initialSelectedId: number | null;
  initialSlot: { date: string; operatoryId: number; startMin: number; providerId: number; durationMin: number | null } | null;
  openFind: boolean;
  recallValues: Record<number, number>;
  showProduction: boolean;
  findPreset: { durationMin: number | null; providerId: number | null };
  canChart: boolean;
  practice: { name: string; phone: string };
  devOutbox: boolean;
  bookFor: { patient: BookPatient; recallTypeId: number | null; recallName: string | null; minutes: number | null; treatment?: boolean } | null;
}) {
  const { date, view, weekStart, avail, today, location, operatories, providers, appointments, canEdit, recallTypes, reminders, timezone, bookFor, online, toReview } = props;
  const router = useRouter();
  const [pending, start] = useTransition();
  const [selectedId, setSelectedId] = useState<number | null>(props.initialSelectedId);
  const [fill, setFill] = useState<{ date: string; operatoryId: number; startMin: number; intro?: string } | null>(null);
  const procsByAppt = useMemo(() => {
    const m = new Map<number, VisitProc[]>();
    for (const p of props.procedures) if (p.appointmentId) m.set(p.appointmentId, [...(m.get(p.appointmentId) ?? []), p]);
    return m;
  }, [props.procedures]);
  const [booking, setBooking] = useState<{ date: string; operatoryId: number; startMin: number; providerId?: number; durationMin?: number | null } | null>(props.initialSlot && props.canEdit ? props.initialSlot : null);
  const [finding, setFinding] = useState(props.openFind && props.canEdit);
  const [error, setError] = useState<string | null>(null);
  const [dragId, setDragId] = useState<number | null>(null);

  const { opensMin, closesMin, slotMin } = location;
  const slots = useMemo(() => {
    const out: number[] = [];
    for (let m = opensMin; m < closesMin; m += slotMin) out.push(m);
    return out;
  }, [opensMin, closesMin, slotMin]);

  const selected = appointments.find((a) => a.id === selectedId) ?? null;
  const byOp = useMemo(() => {
    const m = new Map<number, DayAppointment[]>();
    for (const a of appointments) m.set(a.operatoryId, [...(m.get(a.operatoryId) ?? []), a]);
    return m;
  }, [appointments]);

  // scheduled production: each visit's attached procedures, or its recall type's typical value
  const values = useMemo(() => appointmentValues(appointments, props.procedures, props.recallValues), [appointments, props.procedures, props.recallValues]);
  const production = useMemo(() => {
    const out: Record<string, { cents: number; goal: number | null; sum: ReturnType<typeof summarize> }> = {};
    const focusProv = /^prov:(\d+)$/.exec(props.filter ?? "");
    for (const d of new Set([...appointments.map((a) => a.date), date])) {
      const sum = summarize(appointments.filter((a) => a.date === d), values);
      const working = providers.filter((p) => p.goalCents && avail[p.id] && workingOn(avail[p.id], d).intervals.length);
      if (focusProv) {
        const pid = Number(focusProv[1]);
        const p = providers.find((x) => x.id === pid);
        out[d] = { cents: sum.byProvider[pid] ?? 0, goal: p?.goalCents && working.some((w) => w.id === pid) ? p.goalCents : null, sum };
      } else out[d] = { cents: sum.totalCents, goal: working.length ? working.reduce((t, p) => t + (p.goalCents ?? 0), 0) : null, sum };
    }
    return out;
  }, [appointments, values, providers, avail, date, props.filter]);
  const dayProd = production[date];

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const a of appointments) c[a.status] = (c[a.status] ?? 0) + 1;
    return c;
  }, [appointments]);

  // keep the "booking for" banner (and the week view's filter) while paging
  const bookQs = bookFor ? `&book=${bookFor.patient.id}${bookFor.recallTypeId ? `&recall=${bookFor.recallTypeId}` : ""}${bookFor.treatment ? "&tx=1" : ""}` : "";
  const viewQs = (v: "day" | "week", f = props.filter) => (v === "week" ? `&view=week${f ? `&filter=${f}` : ""}` : "");
  const go = (d: string, v = view, f = props.filter) => router.push(`/schedule?date=${d}${viewQs(v, f)}${bookQs}`);
  const endBooking = () => router.replace(`/schedule?date=${date}${viewQs(view)}`);

  const filter = useMemo(() => {
    const m = /^(prov|op):(\d+)$/.exec(props.filter ?? "");
    return m ? { kind: m[1] as "prov" | "op", id: Number(m[2]) } : null;
  }, [props.filter]);
  const officeHours = useMemo(() => cleanHours(props.office.hours ?? DEFAULT_HOURS), [props.office.hours]);
  const weekDays = useMemo(() => {
    const all = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
    // weekdays always; weekends only when someone works or is booked
    return all.filter((d) => {
      const dw = dayOfWeek(d);
      if (dw !== 0 && dw !== 6) return true;
      return (officeHours[String(dw)] ?? []).length > 0 || appointments.some((a) => a.date === d) || Object.values(avail).some((a) => (a.hours[String(dw)] ?? []).length > 0);
    });
  }, [weekStart, officeHours, appointments, avail]);

  /** Why this appointment's provider shouldn't be working then, if they shouldn't. */
  const conflict = (a: DayAppointment) => {
    if (a.status === "cancelled" || a.status === "broken" || a.status === "complete") return null;
    const pa = avail[a.providerId];
    if (!pa) return null;
    const r = bookedConflict(pa, a.date, a.startMin, a.startMin + a.durationMin);
    return r ? `${a.providerAbbr} is ${r}` : null;
  };

  function onDrop(operatoryId: number, startMin: number, onDate = date) {
    if (dragId == null) return;
    const id = dragId;
    setDragId(null);
    start(async () => {
      const r = await moveAppointment({ id, operatoryId, startMin, date: onDate });
      setError(r.ok ? null : r.error);
    });
  }

  function onWeekSlot(d: string, startMin: number) {
    if (filter?.kind === "op") return setBooking({ date: d, operatoryId: filter.id, startMin });
    if (filter?.kind === "prov") {
      const usual = avail[filter.id]?.defaultOperatoryId;
      const op = operatories.find((o) => o.id === usual) ?? operatories[0];
      return op && setBooking({ date: d, operatoryId: op.id, startMin, providerId: filter.id });
    }
    go(d, "day");
  }

  function changeStatus(id: number, status: string) {
    start(async () => {
      const r = await setAppointmentStatus(id, status);
      setError(r.ok ? null : r.error);
      // a cancellation or no-show frees the time: offer it to the ASAP list
      const a = appointments.find((x) => x.id === id);
      if (r.ok && a && (status === "cancelled" || status === "broken") && a.date >= today && canEdit) {
        setSelectedId(null);
        setFill({ date: a.date, operatoryId: a.operatoryId, startMin: a.startMin, intro: `${a.patientName}'s visit is ${status === "broken" ? "marked broken" : "cancelled"}.` });
      }
    });
  }

  const dow = new Date(date + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });

  return (
    <div className="flex h-full flex-col">
      {/* header */}
      <header className="flex flex-wrap items-center gap-3 border-b border-line bg-panel px-5 py-3">
        <div className="mr-2">
          <h1 className="text-[17px] font-semibold tracking-tight">
            {view === "week" ? `Week of ${formatDate(weekStart, { month: "short", day: "numeric", year: undefined })} – ${formatDate(addDays(weekStart, 6), { month: "short", day: "numeric", year: "numeric" })}` : `${dow}, ${formatDate(date)}`}
          </h1>
          <p className="text-xs text-muted">{location.name} · {appointments.length} appointments</p>
        </div>
        <div className="flex items-center gap-1">
          <button className="btn btn-sm" onClick={() => go(addDays(date, view === "week" ? -7 : -1))} aria-label={view === "week" ? "Previous week" : "Previous day"}>←</button>
          <button className="btn btn-sm" onClick={() => go(today)} disabled={view === "week" ? today >= weekStart && today <= addDays(weekStart, 6) : date === today}>Today</button>
          <button className="btn btn-sm" onClick={() => go(addDays(date, view === "week" ? 7 : 1))} aria-label={view === "week" ? "Next week" : "Next day"}>→</button>
          <input type="date" className="input ml-1 w-36 py-1" value={date} onChange={(e) => e.target.value && go(e.target.value)} />
        </div>
        <div className="flex overflow-hidden rounded-md border border-line text-[12px]" role="group" aria-label="View">
          {(["day", "week"] as const).map((v) => (
            <button key={v} className={`px-2.5 py-1 ${view === v ? "bg-accent text-white" : "bg-panel hover:bg-bg"}`} aria-pressed={view === v} onClick={() => go(date, v)}>
              {v === "day" ? "Day" : "Week"}
            </button>
          ))}
        </div>
        {view === "week" && (
          <select className="input w-48 py-1 text-[12px]" value={props.filter ?? ""} onChange={(e) => go(date, "week", e.target.value || null)} aria-label="Show">
            <option value="">Everyone, all chairs</option>
            <optgroup label="Provider">
              {providers.map((p) => <option key={p.id} value={`prov:${p.id}`}>{p.abbr} · {p.name}</option>)}
            </optgroup>
            <optgroup label="Chair">
              {operatories.map((o) => <option key={o.id} value={`op:${o.id}`}>{o.name}</option>)}
            </optgroup>
          </select>
        )}
        {canEdit && <button className="btn btn-sm" onClick={() => setFinding(true)}>Find a time</button>}
        <Link href="/schedule/hours" className="text-[12px] text-muted hover:text-ink hover:underline">Hours &amp; time off</Link>
        <Link href="/recall/asap" className="text-[12px] text-muted hover:text-ink hover:underline">ASAP list{props.asapCount ? ` (${props.asapCount})` : ""}</Link>
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {toReview > 0 && (
            <Link href="/schedule/online" className="chip bg-warn-soft text-warn hover:underline">{toReview} online booking{toReview === 1 ? "" : "s"} to review</Link>
          )}
          {props.showProduction && view === "day" && dayProd && (
            <span
              className="chip bg-bg text-ink"
              title={
                [
                  dayProd.sum.estimatedCents ? `${money(dayProd.sum.estimatedCents)} of it estimated from recall types (nothing attached yet)` : "",
                  dayProd.sum.emptyVisits ? `${dayProd.sum.emptyVisits} visit${dayProd.sum.emptyVisits === 1 ? "" : "s"} with no procedures attached count $0` : "",
                  dayProd.sum.lostVisits ? `${money(dayProd.sum.lostCents)} lost to ${dayProd.sum.lostVisits} broken visit${dayProd.sum.lostVisits === 1 ? "" : "s"}` : "",
                ]
                  .filter(Boolean)
                  .join("\n") || "Fees of the procedures attached to this day's visits"
              }
            >
              Scheduled {money(dayProd.cents)}
              {dayProd.goal ? <span className={(goalPercent(dayProd.cents, dayProd.goal) ?? 0) >= 100 ? "text-accent" : "text-muted"}> · {goalPercent(dayProd.cents, dayProd.goal)}% of {shortMoney(dayProd.goal)} goal</span> : null}
            </span>
          )}
          {Object.entries(APPT_STATUS)
            .filter(([k]) => counts[k])
            .map(([k, v]) => (
              <span key={k} className={`chip ${v.cls}`}>{v.label} {counts[k]}</span>
            ))}
        </div>
      </header>

      {view === "day" && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line bg-panel px-5 py-1.5 text-[11.5px]">
          <span className="font-medium text-muted">{date === today ? "Today’s providers" : "Providers"}</span>
          {providers.map((p) => {
            const a = avail[p.id];
            const w = a ? workingOn(a, date) : null;
            const ivs = w?.intervals ?? [];
            return (
              <span key={p.id} className="inline-flex items-center gap-1.5" title={p.name}>
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: p.color }} />
                <span className="font-medium">{p.abbr}</span>
                {!ivs.length ? (
                  <span className={w?.off ? "text-warn" : "text-muted"}>{w?.off ? `off${w.off.reason ? ` · ${w.off.reason}` : ""}` : "not working"}</span>
                ) : (
                  <span className="text-muted">
                    {minToLabel(ivs[0].start)}–{minToLabel(ivs[ivs.length - 1].end)}
                    {w?.off && <span className="text-warn"> · {w.off.reason ?? "part off"} {minToLabel(w.off.startMin ?? 0)}–{minToLabel(w.off.endMin ?? 0)}</span>}
                  </span>
                )}
                {props.showProduction && (dayProd?.sum.byProvider[p.id] || (ivs.length && p.goalCents)) ? (
                  <span className="text-muted" title={p.goalCents ? `Scheduled ${money(dayProd?.sum.byProvider[p.id] ?? 0)} of a ${money(p.goalCents)} daily goal` : "Scheduled production"}>
                    · <span className="font-medium text-ink">{shortMoney(dayProd?.sum.byProvider[p.id] ?? 0)}</span>
                    {ivs.length && p.goalCents ? ` / ${shortMoney(p.goalCents)}` : ""}
                  </span>
                ) : null}
              </span>
            );
          })}
        </div>
      )}

      {bookFor && (
        <div className="mx-5 mt-3 flex flex-wrap items-center gap-2 rounded-md border border-accent/30 bg-accent-soft px-3 py-2 text-[13px] text-accent">
          <span>
            Booking <strong>{bookFor.patient.firstName} {bookFor.patient.lastName}</strong>
            {bookFor.recallName ? <> for <strong>{bookFor.recallName}</strong>{bookFor.minutes ? ` (${bookFor.minutes} min)` : ""}</> : null}. Click an open slot{bookFor.recallName ? " in a hygiene chair" : ""}; use ← → to look at other days.
          </span>
          <button className="ml-auto underline" onClick={endBooking}>Stop booking</button>
        </div>
      )}

      {error && (
        <div className="mx-5 mt-3 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-[13px] text-danger">
          {error} <button className="ml-2 underline" onClick={() => setError(null)}>dismiss</button>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        {/* grid */}
        <div className={`min-w-0 flex-1 overflow-auto p-4 ${pending ? "opacity-70" : ""}`}>
          {view === "week" ? (
            <WeekGrid
              days={weekDays}
              today={today}
              appointments={appointments}
              opensMin={opensMin}
              closesMin={closesMin}
              slotMin={slotMin}
              office={{ hours: officeHours, closedDates: props.office.closedDates }}
              filter={filter}
              avail={avail}
              providers={providers}
              selectedId={selectedId}
              dragId={dragId}
              canEdit={canEdit}
              conflict={conflict}
              labCases={props.labCases}
              production={props.showProduction ? production : null}
              onSelect={setSelectedId}
              onDragStart={setDragId}
              onDrop={(d, m) => {
                const a = appointments.find((x) => x.id === dragId);
                if (a) onDrop(a.operatoryId, m, d);
              }}
              onSlot={onWeekSlot}
            />
          ) : (
          <div className="card overflow-hidden">
            <div className="grid" style={{ gridTemplateColumns: `64px repeat(${operatories.length}, minmax(150px, 1fr))` }}>
              {/* column heads */}
              <div className="sticky top-0 z-20 border-b border-line bg-panel" />
              {operatories.map((op) => (
                <div key={op.id} className="sticky top-0 z-20 border-b border-l border-line bg-panel px-3 py-2 text-xs font-semibold text-ink">
                  {op.name}
                </div>
              ))}

              {/* time gutter */}
              <div className="relative">
                {slots.map((m) => (
                  <div key={m} style={{ height: ROW_PX }} className={`pr-2 text-right text-[10px] leading-none text-muted ${m % 60 === 0 ? "border-t border-line pt-0.5" : ""}`}>
                    {m % 60 === 0 ? minToLabel(m) : ""}
                  </div>
                ))}
              </div>

              {/* operatory columns */}
              {operatories.map((op) => (
                <div key={op.id} className="relative border-l border-line">
                  {slots.map((m) => (
                    <div
                      key={m}
                      style={{ height: ROW_PX }}
                      className={`${canEdit ? "cursor-pointer hover:bg-accent-soft" : ""} ${m % 60 === 0 ? "border-t border-line" : m % 30 === 0 ? "border-t border-dashed border-line/70" : ""}`}
                      onClick={() => canEdit && setBooking({ date, operatoryId: op.id, startMin: m })}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={() => onDrop(op.id, m)}
                      title={`Book ${op.name} at ${minToLabel(m)}`}
                    />
                  ))}
                  {(byOp.get(op.id) ?? []).map((a) => {
                    const top = ((a.startMin - opensMin) / slotMin) * ROW_PX;
                    const height = Math.max((a.durationMin / slotMin) * ROW_PX - 2, ROW_PX - 2);
                    const st = APPT_STATUS[a.status];
                    const dim = a.status === "broken" || a.status === "complete";
                    return (
                      <button
                        key={a.id}
                        draggable={canEdit}
                        onDragStart={() => setDragId(a.id)}
                        onDragEnd={() => setDragId(null)}
                        onClick={() => setSelectedId(a.id)}
                        className={`absolute right-1 left-1 flex flex-col justify-start overflow-hidden rounded-md border text-left shadow-sm transition ${st.bar} ${
                          selectedId === a.id ? "border-ink ring-2 ring-ink/20" : "border-line"
                        } ${dim ? "opacity-60" : ""} ${dragId === a.id ? "opacity-40" : ""} ${a.pendingApproval ? "border-dashed border-warn" : ""}`}
                        style={{ top: top + 1, height, borderLeft: `4px solid ${a.providerColor}` }}
                      >
                        <div className="px-1.5 py-0.5 text-[11px] leading-tight">
                          <div className="flex items-center gap-1 font-semibold text-ink">
                            {conflict(a) && <span className="text-warn" title={conflict(a)!}>⚠</span>}
                            {a.medicalAlerts && <span className="text-danger" title={a.medicalAlerts}>⚕</span>}
                            {a.asap && <span className="shrink-0 rounded bg-accent px-1 text-[9px] font-semibold text-white" title="On the ASAP list: would take an earlier time">ASAP</span>}
                            <LabBadge cases={props.labCases[a.id]} />
                            <span className={`truncate ${a.status === "broken" ? "line-through" : ""}`}>{a.patientName}</span>
                            {a.source === "online" && <span className={`ml-auto shrink-0 rounded px-1 text-[9px] font-semibold ${a.pendingApproval ? "bg-warn text-white" : "bg-accent-soft text-accent"}`} title={a.pendingApproval ? "Online request: waiting for approval" : "Booked online"}>{a.pendingApproval ? "REQUEST" : "ONLINE"}</span>}
                          </div>
                          {height > 30 && (
                            <div className="truncate text-muted">
                              {minToLabel(a.startMin)} · {a.reason ?? "—"}
                            </div>
                          )}
                          {height > 46 && (
                            <div className="mt-0.5 flex items-center gap-1">
                              <span className={`chip px-1.5 py-0 text-[10px] ${st.cls}`}>{st.label}</span>
                              <span className="text-[10px] text-muted">{a.providerAbbr}</span>
                            </div>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
          )}
          <p className="mt-2 text-xs text-muted">
            {!canEdit
              ? "View only — your role can't change the schedule."
              : view === "week"
                ? filter
                  ? "Click a time to book. Drag an appointment to another day or time (same chair)."
                  : "Click a time to open that day. Pick a provider or chair above to book from the week."
                : "Click an empty slot to book. Drag an appointment to move it."}
          </p>
        </div>

        {/* side panel */}
        {selected && (
          <aside className="w-80 shrink-0 overflow-auto border-l border-line bg-panel p-4">
            <div className="flex items-start justify-between">
              <div>
                <Link href={`/patients/${selected.patientId}`} className="text-[15px] font-semibold hover:underline">
                  {selected.patientName}
                </Link>
                <div className="text-xs text-muted">Chart #{selected.chartNo}</div>
              </div>
              <button className="text-muted hover:text-ink" onClick={() => setSelectedId(null)} aria-label="Close">✕</button>
            </div>
            {selected.medicalAlerts && (
              <div className="mt-3 rounded-md bg-danger-soft px-2.5 py-1.5 text-xs font-medium text-danger">⚕ {selected.medicalAlerts}</div>
            )}
            {conflict(selected) && (
              <div className="mt-3 rounded-md bg-warn-soft px-2.5 py-1.5 text-xs font-medium text-warn">⚠ {conflict(selected)} — move this visit or pick another provider below.</div>
            )}
            <dl className="mt-4 grid grid-cols-[90px_1fr] gap-y-1.5 text-[13px]">
              {view === "week" && (<><dt className="text-muted">Date</dt><dd><Link className="hover:underline" href={`/schedule?date=${selected.date}`}>{formatDate(selected.date)}</Link></dd></>)}
              <dt className="text-muted">Time</dt>
              <dd>{minToLabel(selected.startMin)} – {minToLabel(selected.startMin + selected.durationMin)}</dd>
              <dt className="text-muted">Chair</dt>
              <dd>{operatories.find((o) => o.id === selected.operatoryId)?.name}</dd>
              <dt className="text-muted">Provider</dt>
              <dd>
                {canEdit ? (
                  <select
                    className="input py-0.5 text-[13px]"
                    value={selected.providerId}
                    disabled={pending}
                    aria-label="Provider"
                    onChange={(e) => {
                      const pid = Number(e.target.value);
                      start(async () => {
                        const r = await reassignAppointment(selected.id, pid);
                        setError(r.ok ? null : r.error);
                      });
                    }}
                  >
                    {providers.map((p) => {
                      const a = avail[p.id];
                      const why = a ? bookedConflict(a, selected.date, selected.startMin, selected.startMin + selected.durationMin) : null;
                      return <option key={p.id} value={p.id}>{p.name}{why ? ` — ${why}` : ""}</option>;
                    })}
                  </select>
                ) : (
                  providers.find((p) => p.id === selected.providerId)?.name
                )}
              </dd>
              <dt className="text-muted">Reason</dt>
              <dd>{selected.reason ?? "—"}</dd>
              <dt className="text-muted">Status</dt>
              <dd><span className={`chip ${APPT_STATUS[selected.status].cls}`}>{APPT_STATUS[selected.status].label}</span></dd>
            </dl>
            <div className="mt-4">
              <div className="label">Move to</div>
              <div className="flex flex-wrap gap-1.5">
                {(canEdit ? (NEXT_STATUS[selected.status] ?? []) : []).map((st) => (
                  <button
                    key={st}
                    className={`btn btn-sm ${st === "broken" || st === "cancelled" ? "btn-danger" : ""}`}
                    disabled={pending}
                    onClick={() => changeStatus(selected.id, st)}
                  >
                    {APPT_STATUS[st].label}
                  </button>
                ))}
              </div>
            </div>
            {props.showProduction && values.get(selected.id) && (
              <div className="mt-3 text-[12px] text-muted">
                Scheduled value: <span className="font-medium text-ink">{money(values.get(selected.id)!.cents)}</span>
                {values.get(selected.id)!.estimated ? " (estimated from the recall type; attach procedures for the exact amount)" : values.get(selected.id)!.cents === 0 ? " (nothing attached)" : ""}
              </div>
            )}
            {props.nextHygiene[selected.id] && <NextHygiene info={props.nextHygiene[selected.id]} appt={selected} canEdit={canEdit} />}
            <VisitTreatment key={`tx-${selected.id}`} appt={selected} procs={procsByAppt.get(selected.id) ?? []} canEdit={canEdit} canChart={props.canChart} today={today} onError={setError} />
            <LabSection cases={props.labCases[selected.id]} patientId={selected.patientId} canEdit={canEdit} />
            <AsapSection key={`asap-${selected.id}`} appt={selected} canEdit={canEdit} onError={setError} onFindEarlier={() => router.push(`/recall/asap?earlier=${selected.id}`)} />
            {online[selected.id] && <OnlinePanel b={online[selected.id]} pending={selected.pendingApproval} canEdit={canEdit} onError={setError} />}
            <div className="mt-4">
              <div className="label">Reminders</div>
              {(reminders[selected.id] ?? []).length ? (
                <ul className="space-y-1 text-[12px]">
                  {reminders[selected.id].map((m, i) => (
                    <li key={i} className="flex gap-1.5">
                      <span className="text-muted">{new Date(m.at).toLocaleString("en-US", { timeZone: timezone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
                      <span>
                        {m.direction === "in"
                          ? m.status === "received" ? (m.purpose === "confirmation" ? "Patient confirmed by text reply" : "Patient texted") : "Patient confirmed by link"
                          : `${m.channel === "sms" ? "Text" : m.channel === "email" ? "Email" : m.channel === "phone" ? "Call" : m.channel} ${m.purpose === "confirmation" ? "booking confirmation" : m.purpose === "asap_offer" ? "offering an earlier time" : m.purpose === "auto_reply" ? "automatic reply" : m.status === "logged" ? "logged" : "reminder"}`}
                        {m.status === "failed" ? <span className="text-danger"> · failed</span> : m.transport === "dev-outbox" ? <span className="text-muted"> · dev outbox</span> : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[12px] text-muted">None sent yet.</p>
              )}
            </div>
            <div className="mt-5 flex gap-2">
              <Link className="btn btn-primary btn-sm" href={`/patients/${selected.patientId}?tab=chart`}>Open chart</Link>
              <Link className="btn btn-sm" href={`/patients/${selected.patientId}?tab=ledger`}>Ledger</Link>
            </div>
          </aside>
        )}
      </div>

      {booking && (
        <BookDialog
          date={booking.date}
          operatory={operatories.find((o) => o.id === booking.operatoryId)!}
          operatories={operatories}
          avail={avail}
          defaultProviderId={booking.providerId}
          startMin={booking.startMin}
          durationMin={booking.durationMin ?? undefined}
          slotMin={slotMin}
          opensMin={opensMin}
          closesMin={closesMin}
          providers={providers}
          recallTypes={recallTypes}
          preset={bookFor ? { patient: bookFor.patient, recallTypeId: bookFor.recallTypeId } : null}
          onClose={() => setBooking(null)}
          onBooked={bookFor ? endBooking : undefined}
          treatmentFirst={!!bookFor?.treatment}
          onFill={() => {
            setFill({ date: booking.date, operatoryId: booking.operatoryId, startMin: booking.startMin });
            setBooking(null);
          }}
        />
      )}
      {finding && (
        <FindTimeDialog
          providers={providers}
          operatories={operatories}
          today={today}
          preset={{
            patient: bookFor ? { id: bookFor.patient.id, name: `${bookFor.patient.firstName} ${bookFor.patient.lastName}` } : null,
            durationMin: props.findPreset.durationMin ?? bookFor?.minutes ?? null,
            providerId: props.findPreset.providerId,
            treatment: !!bookFor?.treatment,
            who: bookFor?.recallTypeId ? "hygienist" : undefined,
            fromDate: date > today ? date : today,
          }}
          onClose={() => setFinding(false)}
          onPick={(p: FindPick) => {
            setFinding(false);
            const o = p.opening;
            const pid = p.patientId ?? bookFor?.patient.id ?? null;
            const qs = pid ? `&book=${pid}${bookFor?.recallTypeId && pid === bookFor.patient.id ? `&recall=${bookFor.recallTypeId}` : ""}${p.treatment ? "&tx=1" : ""}` : "";
            router.push(`/schedule?date=${o.date}&slot=${o.operatoryId}:${o.startMin}:${o.providerId}&len=${p.durationMin}${qs}`);
          }}
        />
      )}
      {fill && (
        <FillOpeningDialog
          key={`${fill.date}-${fill.operatoryId}-${fill.startMin}`}
          slot={{ date: fill.date, operatoryId: fill.operatoryId, startMin: fill.startMin }}
          intro={fill.intro}
          operatories={operatories}
          providers={providers}
          practice={props.practice}
          devOutbox={props.devOutbox}
          today={today}
          onClose={() => setFill(null)}
        />
      )}
    </div>
  );
}

const MATCH: Record<string, string> = {
  existing: "Matched to their chart",
  returning: "Said they're new, but matched an existing chart",
  created: "New patient — chart created from what they typed",
  unmatched: "Said they're a patient, but no chart matched — new chart created",
  ambiguous: "More than one chart matched — new chart created, check for a duplicate",
};

function OnlinePanel({ b, pending, canEdit, onError }: { b: BookingSummary; pending: boolean; canEdit: boolean; onError: (e: string | null) => void }) {
  const [busy, start] = useTransition();
  const act = (decision: "approve" | "decline" | "reviewed") => {
    const reason = decision === "decline" ? window.prompt("Decline this request? Optional note for the record:", "") : "";
    if (reason === null) return;
    start(async () => {
      const r = await decideOnlineBooking(b.id, decision, reason ?? undefined);
      onError(r.ok ? null : r.error);
    });
  };
  return (
    <div className={`mt-4 rounded-md border p-2.5 text-[12px] ${pending || b.needsReview ? "border-warn/40 bg-warn-soft/40" : "border-line"}`}>
      <div className="flex items-center gap-1.5 font-semibold">
        <span>{pending ? "Online request" : "Booked online"}</span>
        <span className="font-normal text-muted">· {b.typeName}</span>
      </div>
      <div className="mt-1 text-muted">{MATCH[b.match] ?? b.match}</div>
      <dl className="mt-1.5 grid grid-cols-[64px_1fr] gap-y-0.5">
        <dt className="text-muted">Typed</dt>
        <dd>{b.firstName} {b.lastName}, born {b.birthDate}</dd>
        {(b.phone || b.email) && (<><dt className="text-muted">Contact</dt><dd>{[b.phone, b.email].filter(Boolean).join(" · ")}</dd></>)}
        {b.insuranceCarrier && (<><dt className="text-muted">Insurance</dt><dd>{b.insuranceCarrier}{b.insuranceMemberId ? ` · ${b.insuranceMemberId}` : ""}</dd></>)}
        {b.notes && (<><dt className="text-muted">Note</dt><dd>{b.notes}</dd></>)}
      </dl>
      {canEdit && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {pending && <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => act("approve")}>Approve</button>}
          {pending && <button className="btn btn-danger btn-sm" disabled={busy} onClick={() => act("decline")}>Decline</button>}
          {!pending && b.needsReview && <button className="btn btn-sm" disabled={busy} onClick={() => act("reviewed")}>Checked — clear flag</button>}
        </div>
      )}
    </div>
  );
}
