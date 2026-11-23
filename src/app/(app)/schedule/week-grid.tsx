"use client";

import Link from "next/link";
import { useMemo } from "react";
import type { DayAppointment } from "@/server/queries";
import { dayOfWeek, intervalsLabel, packLanes, workingOn, type Interval, type ProviderAvail, type WeekHours } from "@/lib/availability";
import { formatDate, minToLabel } from "@/lib/dates";
import { APPT_STATUS } from "@/lib/status";
import type { Prov } from "./schedule-board";
import { LabBadge, type VisitLabCase } from "./visit-extras";
import { goalPercent, shortMoney } from "@/lib/production";

const ROW_PX = 14;
const SHADE = { backgroundImage: "repeating-linear-gradient(135deg, transparent 0 6px, rgba(100,116,139,0.13) 6px 12px)" };

/** The parts of [open, close) not covered by `ivs`. */
function gaps(ivs: Interval[], open: number, close: number): Interval[] {
  const out: Interval[] = [];
  let t = open;
  for (const iv of [...ivs].sort((a, b) => a.start - b.start)) {
    if (iv.start > t) out.push({ start: t, end: Math.min(iv.start, close) });
    t = Math.max(t, iv.end);
  }
  if (t < close) out.push({ start: t, end: close });
  return out.filter((g) => g.end > g.start);
}

const short = (m: number) => minToLabel(m).replace(":00", "").replace(" ", "").toLowerCase();

export function WeekGrid(props: {
  days: string[];
  today: string;
  appointments: DayAppointment[];
  opensMin: number;
  closesMin: number;
  slotMin: number;
  office: { hours: WeekHours; closedDates: string[] };
  filter: { kind: "prov" | "op"; id: number } | null;
  avail: Record<number, ProviderAvail>;
  providers: Prov[];
  selectedId: number | null;
  dragId: number | null;
  canEdit: boolean;
  conflict: (a: DayAppointment) => string | null;
  labCases: Record<number, VisitLabCase[]>;
  production: Record<string, { cents: number; goal: number | null }> | null;
  onSelect: (id: number) => void;
  onDragStart: (id: number | null) => void;
  onDrop: (date: string, startMin: number) => void;
  onSlot: (date: string, startMin: number) => void;
}) {
  const { days, today, appointments, opensMin, closesMin, slotMin, office, filter, avail, providers, selectedId, dragId, canEdit, conflict } = props;
  const slots = useMemo(() => {
    const out: number[] = [];
    for (let m = opensMin; m < closesMin; m += slotMin) out.push(m);
    return out;
  }, [opensMin, closesMin, slotMin]);
  const y = (m: number) => ((m - opensMin) / slotMin) * ROW_PX;

  const shown = useMemo(
    () => appointments.filter((a) => !filter || (filter.kind === "prov" ? a.providerId === filter.id : a.operatoryId === filter.id)),
    [appointments, filter],
  );
  const byDay = useMemo(() => {
    const m = new Map<string, DayAppointment[]>();
    for (const a of shown) m.set(a.date, [...(m.get(a.date) ?? []), a]);
    return m;
  }, [shown]);

  const focus = filter?.kind === "prov" ? avail[filter.id] : null;
  const focusProv = filter?.kind === "prov" ? providers.find((p) => p.id === filter.id) : null;

  // what each day looks like: who's off, and which times to shade
  const dayInfo = (date: string) => {
    const closed = office.closedDates.includes(date);
    if (focus) {
      const w = workingOn(focus, date);
      return { closed, working: w.intervals, off: w.off, offList: [] as { abbr: string; part: boolean; reason: string | null }[] };
    }
    // shade only when nobody is working (falls back to office hours with no providers)
    const all = providers.flatMap((p) => (avail[p.id] ? workingOn(avail[p.id], date).intervals : []));
    const working = closed ? [] : all.length || providers.some((p) => avail[p.id]) ? all : (office.hours[String(dayOfWeek(date))] ?? []);
    const offList = closed
      ? []
      : providers.flatMap((p) => {
          const a = avail[p.id];
          if (!a) return [];
          const w = workingOn(a, date);
          if (w.off && w.off.reason !== "office closed") return [{ abbr: p.abbr, part: w.intervals.length > 0, reason: w.off.reason }];
          return [];
        });
    return { closed, working, off: null, offList };
  };

  return (
    <div className="card overflow-hidden">
      <div className="grid" style={{ gridTemplateColumns: `56px repeat(${days.length}, minmax(130px, 1fr))` }}>
        <div className="sticky top-0 z-20 border-b border-line bg-panel" />
        {days.map((d) => {
          const info = dayInfo(d);
          const n = (byDay.get(d) ?? []).length;
          return (
            <div key={d} className={`sticky top-0 z-20 border-b border-l border-line bg-panel px-2 py-1.5 ${d === today ? "bg-accent-soft/60" : ""}`}>
              <Link href={`/schedule?date=${d}`} className="flex items-baseline gap-1.5 hover:underline" title="Open this day">
                <span className={`text-xs font-semibold ${d === today ? "text-accent" : "text-ink"}`}>{new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" })} {formatDate(d, { month: "short", day: "numeric", year: undefined })}</span>
                <span className="text-[10px] text-muted">{n ? `${n} appt${n === 1 ? "" : "s"}` : ""}</span>
                {props.production?.[d] && (props.production[d].cents > 0 || props.production[d].goal) ? (
                  <span className="ml-auto text-[10px] text-muted" title={props.production[d].goal ? `Scheduled ${shortMoney(props.production[d].cents)} of a ${shortMoney(props.production[d].goal!)} goal` : "Scheduled production"}>
                    <span className="font-medium text-ink">{shortMoney(props.production[d].cents)}</span>
                    {props.production[d].goal ? ` · ${goalPercent(props.production[d].cents, props.production[d].goal)}%` : ""}
                  </span>
                ) : null}
              </Link>
              <div className="mt-0.5 flex min-h-4 flex-wrap gap-1 text-[10px] leading-4">
                {info.closed ? (
                  <span className="text-muted">Office closed</span>
                ) : focus ? (
                  info.off && !info.working.length ? (
                    <span className="rounded bg-warn-soft px-1 text-warn">Off{info.off.reason ? ` · ${info.off.reason}` : ""}</span>
                  ) : info.working.length ? (
                    <span className="text-muted">{intervalsLabel(info.working, short)}{info.off ? <span className="text-warn"> · {info.off.reason ?? "part off"}</span> : null}</span>
                  ) : (
                    <span className="text-muted">Not working</span>
                  )
                ) : (
                  info.offList.map((o) => (
                    <span key={o.abbr} className="rounded bg-warn-soft px-1 text-warn" title={`${o.abbr} ${o.part ? "part of the day off" : "off"}${o.reason ? ` (${o.reason})` : ""}`}>
                      {o.abbr} {o.part ? "½ off" : "off"}
                    </span>
                  ))
                )}
              </div>
            </div>
          );
        })}

        {/* time gutter */}
        <div>
          {slots.map((m) => (
            <div key={m} style={{ height: ROW_PX }} className={`pr-1.5 text-right text-[10px] leading-none text-muted ${m % 60 === 0 ? "border-t border-line pt-0.5" : ""}`}>
              {m % 60 === 0 ? minToLabel(m) : ""}
            </div>
          ))}
        </div>

        {days.map((d) => {
          const info = dayInfo(d);
          const list = byDay.get(d) ?? [];
          const lanes = packLanes(list.map((a) => ({ id: a.id, start: a.startMin, end: a.startMin + a.durationMin })));
          return (
            <div key={d} className="relative border-l border-line">
              {slots.map((m) => (
                <div
                  key={m}
                  style={{ height: ROW_PX }}
                  className={`${canEdit ? "cursor-pointer hover:bg-accent-soft" : ""} ${m % 60 === 0 ? "border-t border-line" : ""}`}
                  onClick={() => canEdit && props.onSlot(d, m)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => props.onDrop(d, m)}
                  title={`${formatDate(d)} ${minToLabel(m)}`}
                />
              ))}
              {/* not working / closed */}
              {gaps(info.working, opensMin, closesMin).map((g) => (
                <div key={g.start} className="pointer-events-none absolute right-0 left-0" style={{ ...SHADE, top: y(g.start), height: y(g.end) - y(g.start) }} />
              ))}
              {focus && info.off && info.working.length > 0 && info.off.startMin != null && (
                <div className="pointer-events-none absolute left-1 text-[10px] text-warn" style={{ top: y(info.off.startMin) + 2 }}>{info.off.reason ?? "Off"}</div>
              )}
              {list.map((a) => {
                const l = lanes.get(a.id) ?? { lane: 0, lanes: 1 };
                const top = y(a.startMin);
                const height = Math.max((a.durationMin / slotMin) * ROW_PX - 2, ROW_PX - 2);
                const st = APPT_STATUS[a.status];
                const warn = conflict(a);
                const dim = a.status === "broken" || a.status === "complete";
                return (
                  <button
                    key={a.id}
                    draggable={canEdit}
                    onDragStart={() => props.onDragStart(a.id)}
                    onDragEnd={() => props.onDragStart(null)}
                    onClick={() => props.onSelect(a.id)}
                    className={`absolute overflow-hidden rounded border text-left text-[10.5px] leading-tight shadow-sm ${st.bar} ${selectedId === a.id ? "z-10 border-ink ring-2 ring-ink/20" : "border-line"} ${dim ? "opacity-60" : ""} ${dragId === a.id ? "opacity-40" : ""} ${a.pendingApproval ? "border-dashed border-warn" : ""}`}
                    style={{ top: top + 1, height, left: `calc(${(l.lane / l.lanes) * 100}% + 2px)`, width: `calc(${100 / l.lanes}% - 4px)`, borderLeft: `3px solid ${a.providerColor}` }}
                    title={`${minToLabel(a.startMin)} ${a.patientName} · ${a.reason ?? ""} · ${a.providerAbbr}${warn ? ` · ⚠ ${warn}` : ""}`}
                  >
                    <div className="px-1 py-px">
                      <div className="flex items-center gap-0.5 font-semibold text-ink">
                        {warn && <span className="text-warn">⚠</span>}
                        {a.asap && <span className="shrink-0 rounded bg-accent px-0.5 text-[8.5px] font-semibold text-white" title="ASAP list">ASAP</span>}
                        <LabBadge cases={props.labCases[a.id]} small />
                        <span className={`truncate ${a.status === "broken" ? "line-through" : ""}`}>{a.patientName}</span>
                      </div>
                      {height > 26 && <div className="truncate text-muted">{minToLabel(a.startMin)}{filter?.kind === "prov" ? "" : ` · ${a.providerAbbr}`}</div>}
                    </div>
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
      {focusProv && (
        <div className="border-t border-line px-3 py-1.5 text-[11px] text-muted">
          Showing {focusProv.name}. Shaded time: not working. Click a time to book them{avail[focusProv.id]?.defaultOperatoryId ? " in their usual chair" : ""}.
        </div>
      )}
    </div>
  );
}
