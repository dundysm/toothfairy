"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { saveFormTemplate } from "@/app/forms-actions";
import { FIELD_TYPES, MAPPABLE, type FieldType, type FormField } from "@/lib/forms";

type Template = { id?: number; name: string; description: string; requiresSignature: boolean; newPatient: boolean; active: boolean; version: number; fields: FormField[] };

const TYPE_LABEL: Record<FieldType, string> = {
  heading: "Section heading",
  statement: "Text to read (no answer)",
  text: "Short answer",
  textarea: "Long answer",
  date: "Date",
  phone: "Phone",
  email: "Email",
  yesno: "Yes / no",
  choice: "Pick one",
  multi: "Tick all that apply",
};

export function FormEditor({ template }: { template: Template }) {
  const router = useRouter();
  const [t, setT] = useState(template);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const setField = (i: number, patch: Partial<FormField>) => setT((x) => ({ ...x, fields: x.fields.map((f, j) => (j === i ? { ...f, ...patch } : f)) }));
  const move = (i: number, d: number) =>
    setT((x) => {
      const f = [...x.fields];
      const j = i + d;
      if (j < 0 || j >= f.length) return x;
      [f[i], f[j]] = [f[j], f[i]];
      return { ...x, fields: f };
    });
  const nextId = () => {
    let n = t.fields.length + 1;
    while (t.fields.some((f) => f.id === `q${n}`)) n++;
    return `q${n}`;
  };

  return (
    <div className="mt-2 flex max-w-4xl flex-col gap-4">
      <h1 className="text-[17px] font-semibold tracking-tight">{template.id ? `Edit ${template.name}` : "New form"} {template.version > 0 && <span className="text-[12px] font-normal text-muted">version {template.version} — saving changes makes version {template.version + 1}; forms already signed keep their wording</span>}</h1>
      <section className="card grid gap-3 p-4 text-[13px] sm:grid-cols-2">
        <label><span className="label">Name (patients see this)</span><input className="input" value={t.name} onChange={(e) => setT({ ...t, name: e.target.value })} /></label>
        <label><span className="label">Short description</span><input className="input" value={t.description} onChange={(e) => setT({ ...t, description: e.target.value })} /></label>
        <div className="flex flex-wrap gap-4 sm:col-span-2">
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={t.requiresSignature} onChange={(e) => setT({ ...t, requiresSignature: e.target.checked })} /> Patient signs it</label>
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={t.newPatient} onChange={(e) => setT({ ...t, newPatient: e.target.checked })} /> Part of the new-patient set</label>
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={t.active} onChange={(e) => setT({ ...t, active: e.target.checked })} /> In use</label>
        </div>
      </section>

      <section className="card overflow-hidden">
        <h2 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Questions</h2>
        <ol className="divide-y divide-line">
          {t.fields.map((f, i) => (
            <li key={i} className="grid gap-2 px-4 py-3 text-[13px] md:grid-cols-[150px_1fr_auto]">
              <select className="input py-1" value={f.type} onChange={(e) => setField(i, { type: e.target.value as FieldType })} aria-label="Question type">
                {FIELD_TYPES.map((k) => <option key={k} value={k}>{TYPE_LABEL[k]}</option>)}
              </select>
              <div className="flex flex-col gap-1.5">
                {f.type === "statement" ? (
                  <textarea className="input" rows={3} value={f.label} onChange={(e) => setField(i, { label: e.target.value })} placeholder="Text the patient reads" aria-label="Text" />
                ) : (
                  <input className="input" value={f.label} onChange={(e) => setField(i, { label: e.target.value })} placeholder={f.type === "heading" ? "Section title" : "Question"} aria-label="Question" />
                )}
                {(f.type === "choice" || f.type === "multi") && (
                  <input className="input" value={(f.options ?? []).join(" | ")} onChange={(e) => setField(i, { options: e.target.value.split("|").map((x) => x.trim()).filter(Boolean) })} placeholder="Options, separated by |" aria-label="Options" />
                )}
                {f.type !== "heading" && f.type !== "statement" && (
                  <div className="flex flex-wrap items-center gap-3 text-[12px] text-muted">
                    <label className="flex items-center gap-1"><input type="checkbox" checked={!!f.required} onChange={(e) => setField(i, { required: e.target.checked })} /> required</label>
                    {f.type === "yesno" && <label className="flex items-center gap-1"><input type="checkbox" checked={!!f.details} onChange={(e) => setField(i, { details: e.target.checked })} /> ask for details on yes</label>}
                    {f.type === "yesno" && (
                      <label className="flex items-center gap-1">
                        medical alert on yes:
                        <input className="input w-48 py-0.5" value={f.alert ?? ""} onChange={(e) => setField(i, { alert: e.target.value || undefined })} placeholder="e.g. Blood thinners" />
                      </label>
                    )}
                    <label className="flex items-center gap-1">
                      updates chart:
                      <select className="input w-36 py-0.5" value={f.maps ?? ""} onChange={(e) => setField(i, { maps: (e.target.value || undefined) as FormField["maps"] })}>
                        <option value="">—</option>
                        {Object.entries(MAPPABLE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                      </select>
                    </label>
                    <span className="text-[11px]">id: {f.id}</span>
                  </div>
                )}
              </div>
              <div className="flex items-start gap-1">
                <button className="btn btn-sm" onClick={() => move(i, -1)} disabled={i === 0} aria-label="Move up">↑</button>
                <button className="btn btn-sm" onClick={() => move(i, 1)} disabled={i === t.fields.length - 1} aria-label="Move down">↓</button>
                <button className="btn btn-sm btn-danger" onClick={() => setT({ ...t, fields: t.fields.filter((_, j) => j !== i) })} aria-label="Remove question">✕</button>
              </div>
            </li>
          ))}
        </ol>
        <div className="border-t border-line px-4 py-2.5">
          <button className="btn btn-sm" onClick={() => setT({ ...t, fields: [...t.fields, { id: nextId(), type: "text", label: "" }] })}>+ Add a question</button>
        </div>
      </section>

      {error && <p className="text-[13px] text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <button className="btn" onClick={() => router.push("/settings")}>Cancel</button>
        <button
          className="btn btn-primary"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const r = await saveFormTemplate({ ...t, fields: t.fields.map((f) => ({ ...f, help: f.help ?? undefined })) });
              if (r.ok) router.push("/settings");
              else setError(r.error);
            })
          }
        >
          {pending ? "Saving…" : "Save form"}
        </button>
      </div>
    </div>
  );
}
