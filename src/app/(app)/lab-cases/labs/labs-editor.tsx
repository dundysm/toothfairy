"use client";

import { useState, useTransition } from "react";
import { saveLab } from "@/app/lab-actions";
import { money } from "@/lib/money";

type LabRow = {
  id: number;
  name: string;
  contact: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  website: string | null;
  accountNo: string | null;
  turnaroundDays: number;
  turnarounds: Record<string, number>;
  notes: string | null;
  active: boolean;
};
type Spend = { cases: number; billed: number; costCents: number; remakes: number; late: number };
type Form = Omit<LabRow, "id" | "turnarounds"> & { overrides: { code: string; days: string }[] };

const EMPTY: Form = { name: "", contact: "", phone: "", email: "", address: "", website: "", accountNo: "", turnaroundDays: 10, overrides: [], notes: "", active: true };

const toForm = (l: LabRow): Form => ({ ...l, overrides: Object.entries(l.turnarounds).map(([code, days]) => ({ code, days: String(days) })) });

export function LabsEditor({ labs, spend, year, canEdit, canSeeCost }: { labs: LabRow[]; spend: Record<number, Spend>; year: string; canEdit: boolean; canSeeCost: boolean }) {
  const [editing, setEditing] = useState<{ id: number | null; form: Form } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setEditing((e) => e && { ...e, form: { ...e.form, [k]: v } });

  function save() {
    if (!editing) return;
    const f = editing.form;
    const turnarounds: Record<string, number> = {};
    for (const o of f.overrides) if (o.code.trim()) turnarounds[o.code.trim().toUpperCase()] = Number(o.days) || 0;
    start(async () => {
      const r = await saveLab(editing.id, { ...f, turnarounds, turnaroundDays: Number(f.turnaroundDays) });
      if (r.ok) {
        setEditing(null);
        setError(null);
      } else setError(r.error);
    });
  }

  return (
    <div className="grid gap-4 p-6 xl:grid-cols-[3fr_2fr]">
      <div className="card h-fit overflow-x-auto">
        <div className="flex items-center border-b border-line px-4 py-2.5">
          <h2 className="text-[13px] font-semibold">Labs</h2>
          {canEdit && <button className="btn btn-sm ml-auto" onClick={() => { setEditing({ id: null, form: EMPTY }); setError(null); }}>+ Add lab</button>}
        </div>
        <table className="table">
          <thead>
            <tr>
              <th>Lab</th>
              <th>Contact</th>
              <th>Turnaround</th>
              <th>Sent in {year}</th>
              {canEdit && <th />}
            </tr>
          </thead>
          <tbody>
            {labs.map((l) => {
              const sp = spend[l.id];
              return (
                <tr key={l.id} className={`align-top ${l.active ? "" : "text-muted"}`}>
                  <td>
                    <div className="font-medium">{l.name}{!l.active && <span className="ml-1.5 text-[11px] font-normal">(inactive)</span>}</div>
                    {l.accountNo && <div className="text-[11px] text-muted">Account {l.accountNo}</div>}
                  </td>
                  <td className="text-[12.5px]">
                    {l.contact && <div>{l.contact}</div>}
                    {l.phone && <div className="text-muted">{l.phone}</div>}
                    {l.email && <div className="text-muted">{l.email}</div>}
                  </td>
                  <td className="text-[12.5px]">
                    {l.turnaroundDays} working days
                    {Object.entries(l.turnarounds).map(([c, d]) => <div key={c} className="text-[11px] text-muted">{c}: {d} days</div>)}
                  </td>
                  <td className="text-[12.5px]">
                    {sp ? (
                      <>
                        {sp.cases} case{sp.cases === 1 ? "" : "s"}
                        {canSeeCost && sp.billed > 0 && <span className="text-muted"> · {money(sp.costCents)}</span>}
                        {(sp.late > 0 || sp.remakes > 0) && <div className="text-[11px] text-muted">{[sp.late ? `${sp.late} late` : "", sp.remakes ? `${sp.remakes} remake${sp.remakes === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ")}</div>}
                      </>
                    ) : (
                      <span className="text-muted">None</span>
                    )}
                  </td>
                  {canEdit && (
                    <td className="text-right">
                      <button className="text-xs text-accent underline" onClick={() => { setEditing({ id: l.id, form: toForm(l) }); setError(null); }}>Edit</button>
                    </td>
                  )}
                </tr>
              );
            })}
            {!labs.length && (
              <tr>
                <td colSpan={canEdit ? 5 : 4} className="py-8 text-center text-muted">No labs yet. Add the labs you send work to.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {editing && (
        <div className="card h-fit p-4 text-[13px]">
          <h2 className="text-[13px] font-semibold">{editing.id ? "Edit lab" : "Add a lab"}</h2>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <label className="col-span-2 flex flex-col gap-1">
              <span className="label">Name</span>
              <input className="input" value={editing.form.name} maxLength={120} onChange={(e) => set("name", e.target.value)} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="label">Contact</span>
              <input className="input" value={editing.form.contact ?? ""} onChange={(e) => set("contact", e.target.value)} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="label">Phone</span>
              <input className="input" value={editing.form.phone ?? ""} onChange={(e) => set("phone", e.target.value)} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="label">Email</span>
              <input className="input" type="email" value={editing.form.email ?? ""} onChange={(e) => set("email", e.target.value)} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="label">Our account #</span>
              <input className="input" value={editing.form.accountNo ?? ""} onChange={(e) => set("accountNo", e.target.value)} />
            </label>
            <label className="col-span-2 flex flex-col gap-1">
              <span className="label">Address (printed on the slip)</span>
              <input className="input" value={editing.form.address ?? ""} onChange={(e) => set("address", e.target.value)} />
            </label>
            <label className="col-span-2 flex flex-col gap-1">
              <span className="label">Website / portal</span>
              <input className="input" value={editing.form.website ?? ""} onChange={(e) => set("website", e.target.value)} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="label">Turnaround (working days)</span>
              <input className="input" type="number" min={1} max={60} value={editing.form.turnaroundDays} onChange={(e) => set("turnaroundDays", Number(e.target.value))} />
            </label>
            <label className="flex items-end gap-2 pb-2">
              <input type="checkbox" checked={editing.form.active} onChange={(e) => set("active", e.target.checked)} /> Active
            </label>
            <div className="col-span-2">
              <div className="label">Longer or shorter for some procedures</div>
              {editing.form.overrides.map((o, i) => (
                <div key={i} className="mt-1 flex items-center gap-2">
                  <input className="input w-28 font-mono" placeholder="D5110" value={o.code} onChange={(e) => set("overrides", editing.form.overrides.map((x, j) => (j === i ? { ...x, code: e.target.value } : x)))} />
                  <input className="input w-20" type="number" min={1} max={60} value={o.days} onChange={(e) => set("overrides", editing.form.overrides.map((x, j) => (j === i ? { ...x, days: e.target.value } : x)))} />
                  <span className="text-muted">days</span>
                  <button className="text-xs text-muted underline" onClick={() => set("overrides", editing.form.overrides.filter((_, j) => j !== i))}>remove</button>
                </div>
              ))}
              <button className="mt-1 text-xs text-accent underline" onClick={() => set("overrides", [...editing.form.overrides, { code: "", days: "" }])}>+ add a procedure code</button>
            </div>
            <label className="col-span-2 flex flex-col gap-1">
              <span className="label">Notes</span>
              <textarea className="input min-h-14" value={editing.form.notes ?? ""} placeholder="Pickup days, rush fees, preferred contact" onChange={(e) => set("notes", e.target.value)} />
            </label>
          </div>
          {error && <p className="mt-3 text-danger">{error}</p>}
          <div className="mt-3 flex gap-2">
            <button className="btn btn-primary btn-sm" disabled={pending} onClick={save}>Save</button>
            <button className="btn btn-sm" onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}
