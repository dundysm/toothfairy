"use client";

import { useState, useTransition } from "react";
import { addTimeOff, removeTimeOff, saveProviderHours } from "@/app/schedule-actions";
import { money, parseMoney } from "@/lib/money";
import { DAY_NAMES, intervalsLabel, type Interval, type TimeOff, type WeekHours } from "@/lib/availability";
import { formatDate, minToLabel } from "@/lib/dates";

type Prov = { id: number; abbr: string; name: string; kind: string; color: string; hours: WeekHours | null; defaultOperatoryId: number | null; dailyGoalCents: number | null };
type Op = { id: number; name: string };

const ORDER = [1, 2, 3, 4, 5, 6, 0];
const TIMES: number[] = [];
for (let m = 5 * 60; m <= 22 * 60; m += 15) TIMES.push(m);

function TimeSelect({ value, onChange, label }: { value: number; onChange: (m: number) => void; label: string }) {
  const opts = TIMES.includes(value) ? TIMES : [...TIMES, value].sort((a, b) => a - b);
  return (
    <select className="input w-28 py-0.5" value={value} onChange={(e) => onChange(Number(e.target.value))} aria-label={label}>
      {opts.map((m) => <option key={m} value={m}>{minToLabel(m)}</option>)}
    </select>
  );
}

/** "Mon–Thu 8:00 AM–12:00 PM, 1:00–5:00 PM · Fri off"-style one-liner. */
function weekSummary(h: WeekHours) {
  const parts: { days: number[]; label: string }[] = [];
  for (const d of ORDER) {
    const label = (h[String(d)] ?? []).length ? intervalsLabel(h[String(d)], minToLabel) : "off";
    const last = parts[parts.length - 1];
    if (last && last.label === label && ORDER.indexOf(last.days[last.days.length - 1]) === ORDER.indexOf(d) - 1) last.days.push(d);
    else parts.push({ days: [d], label });
  }
  return parts
    .filter((p) => !(p.label === "off" && p.days.every((d) => d === 0 || d === 6)))
    .map((p) => {
      const n = (d: number) => DAY_NAMES[d].slice(0, 3);
      const days = p.days.length > 1 ? `${n(p.days[0])}–${n(p.days[p.days.length - 1])}` : n(p.days[0]);
      return `${days} ${p.label}`;
    })
    .join(" · ");
}

export function ProviderHours({ providers, office, ops, canEdit }: { providers: Prov[]; office: WeekHours; ops: Op[]; canEdit: boolean }) {
  const [editing, setEditing] = useState<number | null>(null);
  return (
    <section className="card mt-4">
      <div className="border-b border-line px-4 py-3">
        <h2 className="text-[14px] font-semibold">Weekly hours</h2>
        <p className="text-xs text-muted">Office hours: {weekSummary(office)}. {canEdit ? "" : "Only an owner or admin can change these."}</p>
      </div>
      <ul>
        {providers.map((p) => (
          <li key={p.id} className="border-b border-line last:border-0">
            {editing === p.id ? (
              <HoursForm p={p} office={office} ops={ops} onDone={() => setEditing(null)} />
            ) : (
              <div className="flex items-center gap-3 px-4 py-2.5">
                <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: p.color }} />
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium">{p.name} <span className="font-normal text-muted">· {p.abbr} · {p.kind}</span></div>
                  <div className="truncate text-xs text-muted">
                    {p.hours ? weekSummary(p.hours) : "Office hours"}
                    {p.defaultOperatoryId ? ` · usually in ${ops.find((o) => o.id === p.defaultOperatoryId)?.name ?? "?"}` : ""}
                    {p.dailyGoalCents ? ` · goal ${money(p.dailyGoalCents)}/day` : ""}
                  </div>
                </div>
                {canEdit && <button className="btn btn-sm" onClick={() => setEditing(p.id)}>Edit</button>}
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function HoursForm({ p, office, ops, onDone }: { p: Prov; office: WeekHours; ops: Op[]; onDone: () => void }) {
  const [own, setOwn] = useState(p.hours != null);
  const [h, setH] = useState<WeekHours>(p.hours ?? office);
  const [chair, setChair] = useState<number | null>(p.defaultOperatoryId);
  const [goal, setGoal] = useState(p.dailyGoalCents != null ? String(p.dailyGoalCents / 100) : "");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const setDay = (d: number, list: Interval[]) => setH((x) => ({ ...x, [String(d)]: list }));
  const shown = own ? h : office;

  function save() {
    start(async () => {
      const cents = goal.trim() ? parseMoney(goal) : null;
      if (goal.trim() && cents == null) return setError("The daily goal should be an amount, like 4500");
      const r = await saveProviderHours(p.id, own ? h : null, chair, cents);
      if (r.ok) onDone();
      else setError(r.error);
    });
  }

  return (
    <div className="bg-bg/60 px-4 py-3">
      <div className="flex items-center gap-2">
        <span className="h-3 w-3 rounded-full" style={{ background: p.color }} />
        <span className="text-[13px] font-semibold">{p.name}</span>
      </div>
      <div className="mt-2 flex flex-wrap gap-4 text-[13px]">
        <label className="flex items-center gap-1.5"><input type="radio" checked={!own} onChange={() => setOwn(false)} /> Works office hours</label>
        <label className="flex items-center gap-1.5"><input type="radio" checked={own} onChange={() => setOwn(true)} /> Own hours</label>
      </div>
      <table className="mt-2 text-[13px]">
        <tbody>
          {ORDER.map((d) => {
            const list = shown[String(d)] ?? [];
            return (
              <tr key={d} className={own ? "" : "text-muted"}>
                <td className="w-28 py-1 pr-3">{DAY_NAMES[d]}</td>
                <td className="py-1">
                  {list.length === 0 ? (
                    <span className="text-muted">Off</span>
                  ) : (
                    <span className="flex flex-wrap items-center gap-2">
                      {list.map((iv, i) =>
                        own ? (
                          <span key={i} className="inline-flex items-center gap-1">
                            <TimeSelect value={iv.start} onChange={(m) => setDay(d, list.map((x, j) => (j === i ? { ...x, start: m } : x)))} label={`${DAY_NAMES[d]} block ${i + 1} starts`} />
                            –
                            <TimeSelect value={iv.end} onChange={(m) => setDay(d, list.map((x, j) => (j === i ? { ...x, end: m } : x)))} label={`${DAY_NAMES[d]} block ${i + 1} ends`} />
                            <button className="text-xs text-muted underline" onClick={() => setDay(d, list.filter((_, j) => j !== i))}>remove</button>
                          </span>
                        ) : (
                          <span key={i}>{minToLabel(iv.start)}–{minToLabel(iv.end)}</span>
                        ),
                      )}
                    </span>
                  )}
                </td>
                <td className="py-1 pl-3">
                  {own && list.length < 3 && (
                    <button className="text-xs text-accent underline" onClick={() => setDay(d, [...list, list.length ? { start: Math.min(list[list.length - 1].end + 60, 1260), end: Math.min(list[list.length - 1].end + 240, 1320) } : { start: 480, end: 1020 }])}>
                      {list.length ? "+ add hours" : "works this day"}
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <label className="mt-3 block w-64">
        <span className="label">Usual chair</span>
        <select className="input" value={chair ?? ""} onChange={(e) => setChair(e.target.value ? Number(e.target.value) : null)}>
          <option value="">No usual chair</option>
          {ops.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
        <span className="mt-0.5 block text-[11px] text-muted">Booking in this chair picks them first; online booking puts them here when it&apos;s free.</span>
      </label>
      <label className="mt-3 block w-64">
        <span className="label">Daily production goal</span>
        <input className="input" inputMode="decimal" placeholder="$ per working day" value={goal} onChange={(e) => setGoal(e.target.value)} />
        <span className="mt-0.5 block text-[11px] text-muted">The schedule shows booked production against it for the days they work.</span>
      </label>
      {error && <p className="mt-2 text-[13px] text-danger">{error}</p>}
      <div className="mt-3 flex gap-2">
        <button className="btn btn-primary btn-sm" disabled={pending} onClick={save}>{pending ? "Saving…" : "Save"}</button>
        <button className="btn btn-sm" onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- time off

const REASONS = ["Vacation", "CE course", "Sick", "Personal", "Conference"];

export function TimeOffList({ providers, offs, today, canEdit }: { providers: Prov[]; offs: (TimeOff & { id: number })[]; today: string; canEdit: boolean }) {
  const [providerId, setProviderId] = useState(providers[0]?.id ?? 0);
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(today);
  const [partDay, setPartDay] = useState(false);
  const [startMin, setStartMin] = useState(780);
  const [endMin, setEndMin] = useState(1020);
  const [reason, setReason] = useState("Vacation");
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const prov = (id: number) => providers.find((p) => p.id === id);
  const upcoming = offs.filter((o) => o.endDate >= today);
  const past = offs.filter((o) => o.endDate < today);

  function add(e: React.FormEvent) {
    e.preventDefault();
    start(async () => {
      const r = await addTimeOff({ providerId, startDate, endDate: partDay ? startDate : endDate, startMin: partDay ? startMin : null, endMin: partDay ? endMin : null, reason });
      if (!r.ok) return setError(r.error);
      setError(null);
      const who = prov(providerId)?.name ?? "They";
      setNote(r.conflicts ? `Added. ${who} already has ${r.conflicts} appointment${r.conflicts === 1 ? "" : "s"} booked in that time — they are marked ⚠ on the schedule; move them to someone else or another day.` : "Added.");
    });
  }
  function remove(id: number) {
    if (!window.confirm("Remove this time off?")) return;
    start(async () => {
      const r = await removeTimeOff(id);
      setError(r.ok ? null : r.error);
    });
  }

  const when = (o: TimeOff) =>
    o.startMin != null && o.endMin != null
      ? `${formatDate(o.startDate)}, ${minToLabel(o.startMin)}–${minToLabel(o.endMin)}`
      : o.startDate === o.endDate
        ? formatDate(o.startDate)
        : `${formatDate(o.startDate)} – ${formatDate(o.endDate)}`;
  const row = (o: TimeOff & { id: number }, dim = false) => {
    const p = prov(o.providerId);
    return (
      <tr key={o.id} className={dim ? "text-muted" : ""}>
        <td><span className="mr-1.5 inline-block h-2.5 w-2.5 rounded-full" style={{ background: p?.color }} />{p?.name ?? "?"}</td>
        <td className="whitespace-nowrap">{when(o)}</td>
        <td>{o.reason ?? "—"}</td>
        <td className="text-right">{canEdit && <button className="text-xs text-muted underline hover:text-danger" disabled={pending} onClick={() => remove(o.id)}>remove</button>}</td>
      </tr>
    );
  };

  return (
    <section className="card mt-4">
      <div className="border-b border-line px-4 py-3">
        <h2 className="text-[14px] font-semibold">Time off</h2>
        <p className="text-xs text-muted">Vacations, courses, sick days. Shown on the schedule; online booking won&apos;t offer those times.</p>
      </div>
      {canEdit && (
        <form onSubmit={add} className="flex flex-wrap items-end gap-3 border-b border-line px-4 py-3 text-[13px]">
          <label>
            <span className="label">Provider</span>
            <select className="input" value={providerId} onChange={(e) => setProviderId(Number(e.target.value))}>
              {providers.map((p) => <option key={p.id} value={p.id}>{p.abbr} · {p.name}</option>)}
            </select>
          </label>
          <label>
            <span className="label">{partDay ? "Day" : "First day"}</span>
            <input type="date" className="input w-40" value={startDate} min={today} onChange={(e) => { setStartDate(e.target.value); if (e.target.value > endDate) setEndDate(e.target.value); }} />
          </label>
          {partDay ? (
            <span className="flex items-center gap-1">
              <span>
                <span className="label">From</span>
                <TimeSelect value={startMin} onChange={setStartMin} label="Time off starts" />
              </span>
              <span className="pt-5">–</span>
              <span>
                <span className="label">To</span>
                <TimeSelect value={endMin} onChange={setEndMin} label="Time off ends" />
              </span>
            </span>
          ) : (
            <label>
              <span className="label">Last day</span>
              <input type="date" className="input w-40" value={endDate} min={startDate} onChange={(e) => setEndDate(e.target.value)} />
            </label>
          )}
          <label className="flex items-center gap-1.5 pb-2"><input type="checkbox" checked={partDay} onChange={(e) => setPartDay(e.target.checked)} /> Part of a day</label>
          <label>
            <span className="label">Reason</span>
            <input className="input w-40" list="tf-reasons" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={120} />
            <datalist id="tf-reasons">{REASONS.map((r) => <option key={r} value={r} />)}</datalist>
          </label>
          <button className="btn btn-primary btn-sm mb-0.5" disabled={pending}>{pending ? "Adding…" : "Add time off"}</button>
          {error && <p className="w-full text-[13px] text-danger">{error}</p>}
          {note && !error && <p className={`w-full text-[13px] ${note === "Added." ? "text-accent" : "text-warn"}`}>{note}</p>}
        </form>
      )}
      <table className="table">
        <thead>
          <tr><th>Provider</th><th>When</th><th>Reason</th><th /></tr>
        </thead>
        <tbody>
          {upcoming.map((o) => row(o))}
          {!upcoming.length && <tr><td colSpan={4} className="text-muted">No time off coming up.</td></tr>}
          {past.length > 0 && <tr><td colSpan={4} className="pt-4 text-[11px] font-semibold tracking-wide text-muted uppercase">Last 30 days</td></tr>}
          {past.map((o) => row(o, true))}
        </tbody>
      </table>
    </section>
  );
}
