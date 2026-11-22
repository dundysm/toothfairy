"use client";

import { useMemo, useState, useTransition } from "react";
import { saveTemplate, setTemplateActive } from "@/app/clinical-actions";
import { parseTemplate } from "@/lib/note-template";

type T = { id: number; name: string; category: string | null; body: string; active: boolean };
type Form = { id?: number; name: string; category: string; body: string };

export function TemplateManager({ templates }: { templates: T[] }) {
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const prompts = useMemo(() => (form ? parseTemplate(form.body).filter((s) => s.kind !== "text") : []), [form]);

  function save() {
    if (!form) return;
    start(async () => {
      const r = await saveTemplate({ ...form, category: form.category || undefined });
      if (!r.ok) return setError(r.error);
      setError(null);
      setForm(null);
    });
  }

  function toggle(t: T) {
    start(async () => {
      const r = await setTemplateActive(t.id, !t.active);
      setError(r.ok ? null : r.error);
    });
  }

  return (
    <div className="grid max-w-6xl grid-cols-1 gap-4 lg:grid-cols-[1fr_1fr]">
      <section className="card h-fit overflow-hidden">
        <div className="flex items-center border-b border-line px-4 py-2.5">
          <h2 className="text-[13px] font-semibold">Templates</h2>
          <button className="btn btn-primary btn-sm ml-auto" onClick={() => setForm({ name: "", category: "", body: "" })}>New template</button>
        </div>
        {error && !form && <p className="px-4 pt-2 text-[13px] text-danger">{error}</p>}
        <ul className="divide-y divide-line">
          {templates.map((t) => (
            <li key={t.id} className={`flex items-center gap-2 px-4 py-2.5 text-[13px] ${t.active ? "" : "text-muted"}`}>
              <span className="w-24 shrink-0 text-xs text-muted">{t.category ?? ""}</span>
              <span className="flex-1">{t.name}{!t.active && " (retired)"}</span>
              <button className="text-xs underline" onClick={() => setForm({ id: t.id, name: t.name, category: t.category ?? "", body: t.body })}>Edit</button>
              <button className="text-xs text-muted hover:underline" disabled={pending} onClick={() => toggle(t)}>{t.active ? "Retire" : "Restore"}</button>
            </li>
          ))}
          {!templates.length && <li className="px-4 py-6 text-center text-[13px] text-muted">No templates yet.</li>}
        </ul>
      </section>

      {form && (
        <section className="card flex flex-col gap-3 p-4">
          <h2 className="text-[13px] font-semibold">{form.id ? "Edit template" : "New template"}</h2>
          <div className="grid grid-cols-[1fr_160px] gap-2">
            <div>
              <label className="label" htmlFor="tname">Name</label>
              <input id="tname" className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </div>
            <div>
              <label className="label" htmlFor="tcat">Category</label>
              <input id="tcat" className="input" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} placeholder="Restorative" />
            </div>
          </div>
          <div>
            <label className="label" htmlFor="tbody">Template</label>
            <textarea id="tbody" className="input min-h-64 font-mono text-[12px]" value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} />
          </div>
          <p className="text-[12px] text-muted">
            {prompts.length ? `Prompts: ${prompts.map((s) => (s.kind === "procedures" ? "today's procedures" : s.label)).join(", ")}` : "No prompts yet — add {{Label}} or {{Label: a | b}}."}
          </p>
          {error && <p className="text-[13px] text-danger">{error}</p>}
          <div className="flex gap-2">
            <button className="btn btn-primary" disabled={pending} onClick={save}>{pending ? "Saving…" : "Save"}</button>
            <button className="btn" onClick={() => { setForm(null); setError(null); }}>Cancel</button>
          </div>
        </section>
      )}
    </div>
  );
}
