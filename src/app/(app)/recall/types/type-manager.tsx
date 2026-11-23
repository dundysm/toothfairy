"use client";

import { useState, useTransition } from "react";
import { saveRecallType } from "@/app/recall-actions";

type RecallType = {
  id?: number;
  name: string;
  intervalMonths: number;
  codes: string[];
  minutes: number;
  reason: string | null;
  visitFeeCents: number | null;
  autoAssign: boolean;
  remind: boolean;
  replacesTypeId: number | null;
  active: boolean;
};

export function TypeManager({ types, codes, canEdit }: { types: RecallType[]; codes: { code: string; description: string }[]; canEdit: boolean }) {
  const [editing, setEditing] = useState<RecallType | null>(null);
  const name = (id: number | null) => types.find((t) => t.id === id)?.name;
  return (
    <section className="card max-w-5xl overflow-hidden">
      <div className="flex items-center border-b border-line px-4 py-2.5">
        <div>
          <h2 className="text-[13px] font-semibold">Recall types</h2>
          <p className="text-xs text-muted">Completing one of a type&apos;s procedures starts the clock; the patient is due again after the interval.</p>
        </div>
        {canEdit && (
          <button className="btn btn-sm ml-auto" onClick={() => setEditing({ name: "", intervalMonths: 6, codes: [], minutes: 60, reason: null, visitFeeCents: null, autoAssign: true, remind: true, replacesTypeId: null, active: true })}>
            + New type
          </button>
        )}
      </div>
      <table className="table">
        <thead>
          <tr><th>Name</th><th>Every</th><th>Counts when done</th><th>Visit</th><th>Automatic</th><th /></tr>
        </thead>
        <tbody>
          {types.map((t) => (
            <tr key={t.id} className={t.active ? "" : "text-muted"}>
              <td className="font-medium">{t.name}{!t.active && <span className="chip ml-2 bg-slate-100 text-slate-500">Off</span>}</td>
              <td>{t.intervalMonths} months</td>
              <td className="font-mono text-[12px]">{t.codes.join(", ")}</td>
              <td className="text-[12px]">{t.minutes} min{t.reason ? ` · ${t.reason}` : ""}</td>
              <td className="text-[12px] text-muted">
                {[t.autoAssign && "assigns itself", t.remind ? "sends reminders" : "no reminders of its own", t.replacesTypeId && `ends ${name(t.replacesTypeId)}`].filter(Boolean).join(" · ")}
              </td>
              <td className="text-right">{canEdit && <button className="text-xs text-accent underline" onClick={() => setEditing(t)}>Edit</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {editing && <TypeForm type={editing} types={types} codes={codes} onClose={() => setEditing(null)} />}
    </section>
  );
}

function TypeForm({ type, types, codes, onClose }: { type: RecallType; types: RecallType[]; codes: { code: string; description: string }[]; onClose: () => void }) {
  const [t, setT] = useState(type);
  const [codeText, setCodeText] = useState(type.codes.join(", "));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = <K extends keyof RecallType>(k: K, v: RecallType[K]) => setT((x) => ({ ...x, [k]: v }));
  const listed = codeText.split(/[\s,]+/).map((c) => c.trim().toUpperCase()).filter(Boolean);
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 pt-16" onMouseDown={onClose}>
      <div onMouseDown={(e) => e.stopPropagation()} className="card w-[560px] p-5 shadow-xl">
        <h2 className="text-[15px] font-semibold">{type.id ? `Edit ${type.name}` : "New recall type"}</h2>
        <div className="mt-4 grid grid-cols-2 gap-3">
          <div className="col-span-2">
            <label className="label" htmlFor="tf-name">Name (patients see this in reminders)</label>
            <input id="tf-name" className="input" value={t.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Cleaning & exam" />
          </div>
          <div>
            <label className="label" htmlFor="tf-int">Every (months)</label>
            <input id="tf-int" type="number" min={1} className="input" value={t.intervalMonths} onChange={(e) => set("intervalMonths", Number(e.target.value))} />
          </div>
          <div>
            <label className="label" htmlFor="tf-min">Appointment length (min)</label>
            <input id="tf-min" type="number" min={5} step={5} className="input" value={t.minutes} onChange={(e) => set("minutes", Number(e.target.value))} />
          </div>
          <div>
            <label className="label" htmlFor="tf-fee">Typical visit value</label>
            <input id="tf-fee" className="input" inputMode="decimal" placeholder="first code's fee" value={t.visitFeeCents != null ? String(t.visitFeeCents / 100) : ""} onChange={(e) => set("visitFeeCents", e.target.value.trim() ? Math.round(Number(e.target.value.replace(/[$,]/g, "")) * 100) || 0 : null)} />
            <p className="mt-0.5 text-[11px] text-muted">Counted as scheduled production for a visit booked for this recall with no procedures attached.</p>
          </div>
          <div className="col-span-2">
            <label className="label" htmlFor="tf-codes">Procedure codes that count</label>
            <input id="tf-codes" className="input font-mono" value={codeText} onChange={(e) => setCodeText(e.target.value)} placeholder="D1110, D1120" list="tf-code-list" />
            <datalist id="tf-code-list">{codes.map((c) => <option key={c.code} value={c.code}>{c.description}</option>)}</datalist>
            <p className="mt-0.5 text-[11px] text-muted">{listed.map((c) => `${c} ${codes.find((x) => x.code === c)?.description ?? "(not in your code list)"}`).join(" · ") || "Separate with commas"}</p>
          </div>
          <div className="col-span-2">
            <label className="label" htmlFor="tf-reason">Appointment reason when booked from the recall list</label>
            <input id="tf-reason" className="input" value={t.reason ?? ""} onChange={(e) => set("reason", e.target.value || null)} />
          </div>
          <div className="col-span-2">
            <label className="label" htmlFor="tf-rep">When a patient starts this, take them off</label>
            <select id="tf-rep" className="input" value={t.replacesTypeId ?? ""} onChange={(e) => set("replacesTypeId", e.target.value ? Number(e.target.value) : null)}>
              <option value="">Nothing</option>
              {types.filter((x) => x.id !== t.id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </div>
        </div>
        <div className="mt-3 flex flex-col gap-1.5 text-[13px]">
          <label className="flex items-center gap-2"><input type="checkbox" checked={t.autoAssign} onChange={(e) => set("autoAssign", e.target.checked)} /> Put patients on it automatically when one of the codes is completed</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={t.remind} onChange={(e) => set("remind", e.target.checked)} /> Send recall reminders for it (turn off for x-rays taken at the cleaning)</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={t.active} onChange={(e) => set("active", e.target.checked)} /> In use</label>
        </div>
        {error && <p className="mt-3 text-[13px] text-danger">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button
            className="btn btn-primary"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await saveRecallType({ ...t, reason: t.reason ?? "", codes: codeText });
                if (r.ok) onClose();
                else setError(r.error);
              })
            }
          >
            {pending ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}
