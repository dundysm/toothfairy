"use client";

import { useState, useTransition } from "react";
import { saveRxTemplate } from "@/app/rx-actions";
import { dispenseLabel, RX_CATEGORIES, rxTitle, type Schedule } from "@/lib/rx";

type Row = { id: number; category: string; drug: string; strength: string | null; form: string | null; quantity: number; sig: string; refills: number; schedule: Schedule | null; dispenseAsWritten: boolean; note: string | null; active: boolean };
type Form = Omit<Row, "id">;
const EMPTY: Form = { category: "Antibiotic", drug: "", strength: "", form: "", quantity: 1, sig: "", refills: 0, schedule: null, dispenseAsWritten: false, note: "", active: true };

/** The practice's Rx list: what shows when writing a prescription, with the usual directions. */
export function RxListEditor({ rows, canEdit }: { rows: Row[]; canEdit: boolean }) {
  const [editing, setEditing] = useState<{ id: number | null; f: Form } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setEditing((e) => e && { ...e, f: { ...e.f, [k]: v } });
  const groups = [...new Set(rows.map((r) => r.category))];

  function save() {
    if (!editing) return;
    start(async () => {
      const r = await saveRxTemplate(editing.id, editing.f);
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
          <h2 className="text-[13px] font-semibold">Rx list</h2>
          <span className="ml-3 text-[12px] text-muted">Usual adult directions; the prescriber can change any of it when writing.</span>
          {canEdit && <button className="btn btn-sm ml-auto" onClick={() => { setEditing({ id: null, f: EMPTY }); setError(null); }}>+ Add</button>}
        </div>
        <table className="table">
          <tbody>
            {groups.map((g) => [
              <tr key={g}><td colSpan={canEdit ? 4 : 3} className="bg-bg/60 text-[10.5px] font-semibold tracking-wide text-muted uppercase">{g}</td></tr>,
              ...rows.filter((r) => r.category === g).map((r) => (
                <tr key={r.id} className={`align-top ${r.active ? "" : "text-muted"}`}>
                  <td>
                    <div className="font-medium">
                      {rxTitle(r)}
                      {r.schedule && <span className="ml-1.5 rounded bg-warn-soft px-1 text-[10px] font-semibold text-warn">C-{r.schedule}</span>}
                      {!r.active && <span className="ml-1.5 text-[11px] font-normal">(hidden)</span>}
                    </div>
                    {r.note && <div className="text-[11px] text-muted">{r.note}</div>}
                  </td>
                  <td className="whitespace-nowrap text-[12.5px]">{dispenseLabel(r)}{r.refills ? ` · ${r.refills} RF` : ""}</td>
                  <td className="text-[12.5px]">{r.sig}</td>
                  {canEdit && <td className="text-right"><button className="text-xs text-accent underline" onClick={() => { setEditing({ id: r.id, f: { ...r } }); setError(null); }}>Edit</button></td>}
                </tr>
              )),
            ])}
          </tbody>
        </table>
      </div>

      {editing && (
        <div className="card h-fit p-4 text-[13px]">
          <h2 className="text-[13px] font-semibold">{editing.id ? "Edit" : "Add to the Rx list"}</h2>
          <div className="mt-3 grid grid-cols-4 gap-3">
            <label className="col-span-2 flex flex-col gap-1">
              <span className="label">Group</span>
              <select className="input" value={editing.f.category} onChange={(e) => set("category", e.target.value)}>
                {RX_CATEGORIES.map((c) => <option key={c}>{c}</option>)}
              </select>
            </label>
            <label className="col-span-2 flex flex-col gap-1">
              <span className="label">Controlled</span>
              <select className="input" value={editing.f.schedule ?? ""} onChange={(e) => set("schedule", (e.target.value || null) as Schedule | null)}>
                <option value="">No</option>
                {(["II", "III", "IV", "V"] as const).map((x) => <option key={x} value={x}>Schedule {x}</option>)}
              </select>
            </label>
            <label className="col-span-2 flex flex-col gap-1">
              <span className="label">Drug</span>
              <input className="input" value={editing.f.drug} onChange={(e) => set("drug", e.target.value)} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="label">Strength</span>
              <input className="input" value={editing.f.strength ?? ""} onChange={(e) => set("strength", e.target.value)} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="label">Form</span>
              <input className="input" value={editing.f.form ?? ""} onChange={(e) => set("form", e.target.value)} />
            </label>
            <label className="col-span-4 flex flex-col gap-1">
              <span className="label">Sig</span>
              <textarea className="input min-h-14" value={editing.f.sig} onChange={(e) => set("sig", e.target.value)} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="label">Dispense #</span>
              <input className="input" type="number" min={1} value={editing.f.quantity} onChange={(e) => set("quantity", Math.round(Number(e.target.value)))} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="label">Refills</span>
              <input className="input" type="number" min={0} max={11} value={editing.f.refills} onChange={(e) => set("refills", Math.round(Number(e.target.value)))} />
            </label>
            <label className="col-span-2 flex items-end gap-2 pb-2">
              <input type="checkbox" checked={editing.f.dispenseAsWritten} onChange={(e) => set("dispenseAsWritten", e.target.checked)} /> Dispense as written
            </label>
            <label className="col-span-4 flex flex-col gap-1">
              <span className="label">Note to the pharmacist</span>
              <input className="input" value={editing.f.note ?? ""} onChange={(e) => set("note", e.target.value)} />
            </label>
            <label className="col-span-4 flex items-center gap-2">
              <input type="checkbox" checked={editing.f.active} onChange={(e) => set("active", e.target.checked)} /> Show when writing prescriptions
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
