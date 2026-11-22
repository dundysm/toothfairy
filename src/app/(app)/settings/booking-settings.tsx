"use client";

import { useState, useTransition } from "react";
import { saveBookingSettings, saveBookingType, saveOfficeHours } from "@/app/booking-actions";
import { DAY_NAMES, type Interval, type WeekHours } from "@/lib/availability";
import { formatDate, hhmmToMin, minToHHMM } from "@/lib/dates";

type BookingType = {
  id?: number;
  name: string;
  description: string | null;
  minutes: number;
  audience: "new" | "existing" | "both";
  providerKind: "dentist" | "hygienist" | "any";
  providerIds: number[];
  operatoryIds: number[];
  recallTypeId: number | null;
  reason: string | null;
  active: boolean;
};

type Props = {
  settings: { enabled: boolean; slug: string; autoConfirm: boolean; leadHours: number; horizonDays: number; message: string };
  hours: WeekHours;
  closedDates: string[];
  types: BookingType[];
  ops: { id: number; name: string }[];
  providers: { id: number; label: string; kind: string }[];
  recallTypes: { id: number; name: string }[];
  origin: string;
};

const ORDER = [1, 2, 3, 4, 5, 6, 0];
const AUDIENCE = { new: "New patients", existing: "Current patients", both: "Everyone" };

export function BookingSettings(props: Props) {
  const [v, setV] = useState(props.settings);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const url = `${props.origin}/book/${v.slug}`;
  const set = <K extends keyof typeof v>(k: K, val: (typeof v)[K]) => setV((x) => ({ ...x, [k]: val }));
  return (
    <section className="card overflow-hidden">
      <div className="border-b border-line px-4 py-2.5">
        <h2 className="text-[13px] font-semibold">Online booking</h2>
        <p className="mt-0.5 text-xs text-muted">A public page patients use to book. Link it from your website and Google profile.</p>
      </div>
      <div className="grid gap-3 px-4 py-3 text-[13px] sm:grid-cols-2">
        <label className="flex items-center gap-2 sm:col-span-2">
          <input type="checkbox" checked={v.enabled} onChange={(e) => set("enabled", e.target.checked)} />
          <span className="font-medium">Take bookings online</span>
        </label>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="bk-slug">Booking link</label>
          <div className="flex items-center gap-2">
            <span className="text-muted">{props.origin}/book/</span>
            <input id="bk-slug" className="input w-48" value={v.slug} onChange={(e) => set("slug", e.target.value)} />
            <button type="button" className="btn btn-sm" onClick={() => navigator.clipboard?.writeText(url)}>Copy link</button>
            {props.settings.enabled && <a className="btn btn-sm" href={`/book/${props.settings.slug}`} target="_blank" rel="noreferrer">Open</a>}
          </div>
        </div>
        <fieldset className="sm:col-span-2">
          <legend className="label">When someone books</legend>
          <label className="mr-4 inline-flex items-center gap-1.5"><input type="radio" checked={v.autoConfirm} onChange={() => set("autoConfirm", true)} /> Book it straight away</label>
          <label className="inline-flex items-center gap-1.5"><input type="radio" checked={!v.autoConfirm} onChange={() => set("autoConfirm", false)} /> Hold the time until staff approve it</label>
        </fieldset>
        <label>
          <span className="label">Earliest booking (hours from now)</span>
          <input type="number" min={0} className="input w-28" value={v.leadHours} onChange={(e) => set("leadHours", Number(e.target.value))} />
        </label>
        <label>
          <span className="label">Book up to (days ahead)</span>
          <input type="number" min={1} className="input w-28" value={v.horizonDays} onChange={(e) => set("horizonDays", Number(e.target.value))} />
        </label>
        <label className="sm:col-span-2">
          <span className="label">Message on the booking page (optional)</span>
          <input className="input" value={v.message} onChange={(e) => set("message", e.target.value)} placeholder="e.g. Running late? Call us — we'll fit you in if we can." />
        </label>
      </div>
      <div className="flex items-center gap-3 border-t border-line px-4 py-2.5">
        {msg && <span className={`text-[13px] ${msg.ok ? "text-accent" : "text-danger"}`}>{msg.text}</span>}
        <button className="btn btn-primary btn-sm ml-auto" disabled={pending} onClick={() => start(async () => { const r = await saveBookingSettings(v); setMsg(r.ok ? { ok: true, text: "Saved" } : { ok: false, text: r.error }); })}>
          {pending ? "Saving…" : "Save"}
        </button>
      </div>
      <HoursEditor hours={props.hours} closedDates={props.closedDates} />
      <TypesEditor types={props.types} ops={props.ops} providers={props.providers} recallTypes={props.recallTypes} />
    </section>
  );
}

function HoursEditor({ hours, closedDates }: { hours: WeekHours; closedDates: string[] }) {
  const [h, setH] = useState<WeekHours>(hours);
  const [closed, setClosed] = useState(closedDates);
  const [newDate, setNewDate] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const setDay = (d: number, list: Interval[]) => setH((x) => ({ ...x, [String(d)]: list }));
  return (
    <div className="border-t border-line px-4 py-3">
      <h3 className="text-[13px] font-semibold">Office hours</h3>
      <p className="text-xs text-muted">Online booking only offers times inside these hours. Leave a gap for lunch.</p>
      <table className="mt-2 text-[13px]">
        <tbody>
          {ORDER.map((d) => {
            const list = h[String(d)] ?? [];
            return (
              <tr key={d}>
                <td className="w-28 py-1 pr-3">{DAY_NAMES[d]}</td>
                <td className="py-1">
                  {list.length === 0 ? (
                    <span className="text-muted">Closed</span>
                  ) : (
                    <span className="flex flex-wrap items-center gap-2">
                      {list.map((iv, i) => (
                        <span key={i} className="inline-flex items-center gap-1">
                          <input type="time" step={900} className="input w-28 py-0.5" value={minToHHMM(iv.start)} onChange={(e) => setDay(d, list.map((x, j) => (j === i ? { ...x, start: hhmmToMin(e.target.value) } : x)))} aria-label={`${DAY_NAMES[d]} opening ${i + 1} starts`} />
                          –
                          <input type="time" step={900} className="input w-28 py-0.5" value={minToHHMM(iv.end)} onChange={(e) => setDay(d, list.map((x, j) => (j === i ? { ...x, end: hhmmToMin(e.target.value) } : x)))} aria-label={`${DAY_NAMES[d]} opening ${i + 1} ends`} />
                          <button className="text-xs text-muted underline" onClick={() => setDay(d, list.filter((_, j) => j !== i))}>remove</button>
                        </span>
                      ))}
                    </span>
                  )}
                </td>
                <td className="py-1 pl-3">
                  {list.length < 3 && (
                    <button className="text-xs text-accent underline" onClick={() => setDay(d, [...list, list.length ? { start: Math.min(list[list.length - 1].end + 60, 1380), end: Math.min(list[list.length - 1].end + 240, 1440) } : { start: 480, end: 1020 }])}>
                      {list.length ? "+ add hours" : "open"}
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="mt-3">
        <span className="label">Closed on</span>
        <div className="flex flex-wrap items-center gap-1.5">
          {closed.map((d) => (
            <span key={d} className="chip bg-bg text-ink">
              {formatDate(d)} <button className="ml-1 text-muted" onClick={() => setClosed(closed.filter((x) => x !== d))} aria-label={`Reopen ${d}`}>✕</button>
            </span>
          ))}
          <input type="date" className="input w-40 py-0.5" value={newDate} onChange={(e) => setNewDate(e.target.value)} aria-label="Add a closed date" />
          <button className="btn btn-sm" disabled={!newDate} onClick={() => { setClosed([...new Set([...closed, newDate])].sort()); setNewDate(""); }}>Add</button>
        </div>
      </div>
      <div className="mt-3 flex items-center gap-3">
        {msg && <span className={`text-[13px] ${msg.ok ? "text-accent" : "text-danger"}`}>{msg.text}</span>}
        <button className="btn btn-sm ml-auto" disabled={pending} onClick={() => start(async () => { const r = await saveOfficeHours(h, closed); setMsg(r.ok ? { ok: true, text: "Hours saved" } : { ok: false, text: r.error }); })}>
          {pending ? "Saving…" : "Save hours"}
        </button>
      </div>
    </div>
  );
}

function TypesEditor({ types, ops, providers, recallTypes }: { types: BookingType[]; ops: Props["ops"]; providers: Props["providers"]; recallTypes: Props["recallTypes"] }) {
  const [editing, setEditing] = useState<BookingType | null>(null);
  const opName = (id: number) => ops.find((o) => o.id === id)?.name ?? "?";
  return (
    <div className="border-t border-line">
      <div className="flex items-center px-4 pt-3">
        <div>
          <h3 className="text-[13px] font-semibold">Visits patients can book</h3>
          <p className="text-xs text-muted">Each one says how long it takes and which chairs and providers it can use.</p>
        </div>
        <button className="btn btn-sm ml-auto" onClick={() => setEditing({ name: "", description: null, minutes: 30, audience: "both", providerKind: "dentist", providerIds: [], operatoryIds: [], recallTypeId: null, reason: null, active: true })}>+ Add</button>
      </div>
      <table className="table mt-2">
        <tbody>
          {types.map((t) => (
            <tr key={t.id} className={t.active ? "" : "text-muted"}>
              <td className="font-medium">{t.name}{!t.active && <span className="chip ml-2 bg-slate-100 text-slate-500">Off</span>}</td>
              <td className="text-[12px]">{t.minutes} min</td>
              <td className="text-[12px]">{AUDIENCE[t.audience]}</td>
              <td className="text-[12px] text-muted">
                {t.providerKind === "any" ? "Any provider" : t.providerKind === "dentist" ? "Dentist" : "Hygienist"} · {t.operatoryIds.length ? t.operatoryIds.map(opName).join(", ") : "any chair"}
              </td>
              <td className="text-right"><button className="text-xs text-accent underline" onClick={() => setEditing(t)}>Edit</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      {editing && <TypeForm type={editing} ops={ops} providers={providers} recallTypes={recallTypes} onClose={() => setEditing(null)} />}
    </div>
  );
}

function TypeForm({ type, ops, providers, recallTypes, onClose }: { type: BookingType; ops: Props["ops"]; providers: Props["providers"]; recallTypes: Props["recallTypes"]; onClose: () => void }) {
  const [t, setT] = useState(type);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = <K extends keyof BookingType>(k: K, v: BookingType[K]) => setT((x) => ({ ...x, [k]: v }));
  const toggle = (k: "providerIds" | "operatoryIds", id: number) => set(k, t[k].includes(id) ? t[k].filter((x) => x !== id) : [...t[k], id]);
  const eligible = providers.filter((p) => (t.providerKind === "any" ? p.kind !== "assistant" : p.kind === t.providerKind));
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-auto bg-black/30 py-12" onMouseDown={onClose}>
      <div onMouseDown={(e) => e.stopPropagation()} className="card w-[560px] p-5 shadow-xl">
        <h2 className="text-[15px] font-semibold">{type.id ? `Edit ${type.name}` : "New online visit"}</h2>
        <div className="mt-4 grid grid-cols-2 gap-3 text-[13px]">
          <label className="col-span-2"><span className="label">Name (patients see this)</span><input className="input" value={t.name} onChange={(e) => set("name", e.target.value)} /></label>
          <label className="col-span-2"><span className="label">Description (optional)</span><input className="input" value={t.description ?? ""} onChange={(e) => set("description", e.target.value || null)} /></label>
          <label><span className="label">Length (minutes)</span><input type="number" min={10} step={5} className="input" value={t.minutes} onChange={(e) => set("minutes", Number(e.target.value))} /></label>
          <label>
            <span className="label">Who can book it</span>
            <select className="input" value={t.audience} onChange={(e) => set("audience", e.target.value as BookingType["audience"])}>
              {Object.entries(AUDIENCE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </label>
          <label>
            <span className="label">With</span>
            <select className="input" value={t.providerKind} onChange={(e) => setT((x) => ({ ...x, providerKind: e.target.value as BookingType["providerKind"], providerIds: [] }))}>
              <option value="dentist">A dentist</option>
              <option value="hygienist">A hygienist</option>
              <option value="any">Anyone</option>
            </select>
          </label>
          <label>
            <span className="label">Counts as recall</span>
            <select className="input" value={t.recallTypeId ?? ""} onChange={(e) => set("recallTypeId", e.target.value ? Number(e.target.value) : null)}>
              <option value="">No</option>
              {recallTypes.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </label>
          <div className="col-span-2">
            <span className="label">Only these providers (none ticked = any of them)</span>
            <div className="flex flex-wrap gap-3">{eligible.map((p) => <label key={p.id} className="flex items-center gap-1.5"><input type="checkbox" checked={t.providerIds.includes(p.id)} onChange={() => toggle("providerIds", p.id)} />{p.label}</label>)}</div>
          </div>
          <div className="col-span-2">
            <span className="label">In these chairs (none ticked = any chair)</span>
            <div className="flex flex-wrap gap-3">{ops.map((o) => <label key={o.id} className="flex items-center gap-1.5"><input type="checkbox" checked={t.operatoryIds.includes(o.id)} onChange={() => toggle("operatoryIds", o.id)} />{o.name}</label>)}</div>
          </div>
          <label className="col-span-2"><span className="label">Reason on the schedule</span><input className="input" value={t.reason ?? ""} onChange={(e) => set("reason", e.target.value || null)} placeholder={`${t.name || "Visit"} (online)`} /></label>
          <label className="col-span-2 flex items-center gap-2"><input type="checkbox" checked={t.active} onChange={(e) => set("active", e.target.checked)} /> Offer it online</label>
        </div>
        {error && <p className="mt-3 text-[13px] text-danger">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={pending} onClick={() => start(async () => { const r = await saveBookingType({ ...t, description: t.description ?? "", reason: t.reason ?? "" }); if (r.ok) onClose(); else setError(r.error); })}>
            {pending ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}
