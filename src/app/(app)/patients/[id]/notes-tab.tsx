"use client";

import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { deleteDraftNote, saveNote, signNote } from "@/app/clinical-actions";
import { formatDate } from "@/lib/dates";
import { fillTemplate, missingPrompts, parseTemplate } from "@/lib/note-template";

type NoteRow = {
  id: number;
  parentId: number | null;
  noteDate: string;
  providerId: number | null;
  provider: string | null;
  body: string;
  status: "draft" | "signed";
  authorId: number;
  authorName: string;
  signedName: string | null;
  signedAt: string | null;
};
type Note = NoteRow & { addenda: NoteRow[] };
type Template = { id: number; name: string; category: string | null; body: string };

type Props = {
  patientId: number;
  notes: Note[];
  templates: Template[];
  providers: { id: number; abbr: string; name: string }[];
  proceduresToday: string[];
  today: string;
  me: { id: number; providerId: number | null };
  defaultProviderId: number | null;
  canWrite: boolean;
  canSign: boolean;
  canManageTemplates: boolean;
};

type Draft = { noteId?: number; parentId?: number; noteDate: string; providerId: number | null; body: string };

export function NotesTab(props: Props) {
  const { patientId, notes, templates, providers, proceduresToday, today, me, defaultProviderId, canWrite, canSign, canManageTemplates } = props;
  const fresh = (): Draft => ({ noteDate: today, providerId: me.providerId ?? defaultProviderId, body: "" });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const parentOf = (id?: number) => notes.find((n) => n.id === id) ?? null;

  function save(andSign: boolean) {
    if (!draft) return;
    start(async () => {
      const r = await saveNote({ ...draft, patientId });
      if (!r.ok) return setError(r.error);
      if (andSign) {
        const sres = await signNote(r.id!);
        if (!sres.ok) {
          setDraft({ ...draft, noteId: r.id });
          return setError(`Saved as draft, but not signed: ${sres.error}`);
        }
      }
      setError(null);
      setDraft(null);
    });
  }

  function sign(id: number) {
    if (!confirm("Sign this note? Signed notes are locked; corrections are made with an addendum.")) return;
    start(async () => {
      const r = await signNote(id);
      setError(r.ok ? null : r.error);
    });
  }

  function remove(id: number) {
    if (!confirm("Delete this draft?")) return;
    start(async () => {
      const r = await deleteDraftNote(id);
      setError(r.ok ? null : r.error);
    });
  }

  const editable = (n: NoteRow) => n.status === "draft" && canWrite && (n.authorId === me.id || canSign);

  return (
    <div className={`grid grid-cols-1 gap-4 ${draft ? "xl:grid-cols-[1fr_minmax(380px,40%)]" : ""}`}>
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <h2 className="text-[13px] font-semibold">Clinical notes</h2>
          <span className="text-xs text-muted">{notes.length} note{notes.length === 1 ? "" : "s"}</span>
          {canManageTemplates && <Link className="text-xs text-muted underline" href="/note-templates">Templates</Link>}
          {canWrite && !draft && <button className="btn btn-primary btn-sm ml-auto" onClick={() => setDraft(fresh())}>New note</button>}
        </div>
        {error && <p className="text-[13px] text-danger">{error}</p>}
        {!notes.length && <div className="card p-6 text-center text-[13px] text-muted">No clinical notes yet.</div>}
        {notes.map((n) => (
          <article key={n.id} className={`card p-4 ${n.status === "draft" ? "border-warn/50" : ""}`}>
            <NoteHeader n={n} />
            <p className="mt-2 text-[13px] leading-relaxed whitespace-pre-wrap">{n.body}</p>
            {n.addenda.map((a) => (
              <div key={a.id} className={`mt-3 border-l-2 pl-3 ${a.status === "draft" ? "border-warn" : "border-accent/50"}`}>
                <NoteHeader n={a} addendum />
                <p className="mt-1 text-[13px] whitespace-pre-wrap">{a.body}</p>
                <NoteActions n={a} editable={editable(a)} canSign={canSign} pending={pending} onEdit={() => setDraft({ noteId: a.id, parentId: n.id, noteDate: a.noteDate, providerId: a.providerId, body: a.body })} onSign={() => sign(a.id)} onDelete={a.authorId === me.id ? () => remove(a.id) : undefined} />
              </div>
            ))}
            <NoteActions
              n={n}
              editable={editable(n)}
              canSign={canSign}
              pending={pending}
              onEdit={() => setDraft({ noteId: n.id, noteDate: n.noteDate, providerId: n.providerId, body: n.body })}
              onSign={() => sign(n.id)}
              onDelete={n.authorId === me.id ? () => remove(n.id) : undefined}
              onAddendum={canWrite && n.status === "signed" && !draft ? () => setDraft({ parentId: n.id, noteDate: today, providerId: me.providerId ?? n.providerId, body: "" }) : undefined}
            />
          </article>
        ))}
      </div>

      {draft && (
        <Editor
          draft={draft}
          setDraft={setDraft}
          parent={parentOf(draft.parentId)}
          templates={templates}
          providers={providers}
          proceduresToday={proceduresToday}
          today={today}
          canSign={canSign}
          pending={pending}
          onSave={save}
          onCancel={() => { setDraft(null); setError(null); }}
        />
      )}
    </div>
  );
}

function NoteHeader({ n, addendum }: { n: NoteRow; addendum?: boolean }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 text-[12px]">
      <span className="font-semibold">{addendum ? "Addendum" : formatDate(n.noteDate)}</span>
      {addendum && <span className="text-muted">{formatDate(n.noteDate)}</span>}
      {n.provider && <span className="text-muted">· {n.provider}</span>}
      <span className="text-muted">· written by {n.authorName}</span>
      {n.status === "signed" ? (
        <span className="chip bg-accent-soft text-accent" title={n.signedAt ? new Date(n.signedAt).toLocaleString() : undefined}>Signed by {n.signedName}</span>
      ) : (
        <span className="chip bg-warn-soft text-warn">Draft — not signed</span>
      )}
    </div>
  );
}

function NoteActions(p: { n: NoteRow; editable: boolean; canSign: boolean; pending: boolean; onEdit: () => void; onSign: () => void; onDelete?: () => void; onAddendum?: () => void }) {
  const { n } = p;
  if (n.status === "signed" && !p.onAddendum) return null;
  return (
    <div className="mt-2 flex gap-3 text-xs">
      {n.status === "draft" && p.editable && <button className="text-muted hover:underline" onClick={p.onEdit}>Edit</button>}
      {n.status === "draft" && p.canSign && <button className="font-medium text-accent hover:underline" disabled={p.pending} onClick={p.onSign}>Sign</button>}
      {n.status === "draft" && p.onDelete && <button className="text-muted hover:text-danger" disabled={p.pending} onClick={p.onDelete}>Delete</button>}
      {p.onAddendum && <button className="text-muted hover:underline" onClick={p.onAddendum}>Add addendum</button>}
    </div>
  );
}

function Editor(p: {
  draft: Draft;
  setDraft: (d: Draft) => void;
  parent: Note | null;
  templates: Template[];
  providers: Props["providers"];
  proceduresToday: string[];
  today: string;
  canSign: boolean;
  pending: boolean;
  onSave: (andSign: boolean) => void;
  onCancel: () => void;
}) {
  const { draft, setDraft, parent, templates, providers, proceduresToday, today, canSign, pending, onSave, onCancel } = p;
  const [templateId, setTemplateId] = useState<number | "">("");
  const [values, setValues] = useState<Record<string, string>>({});
  const tpl = templates.find((t) => t.id === templateId) ?? null;
  const segments = useMemo(() => (tpl ? parseTemplate(tpl.body) : []), [tpl]);
  const prompts = segments.filter((s) => s.kind === "choice" || s.kind === "input");
  const missing = missingPrompts(segments, values);

  function insert() {
    const text = fillTemplate(segments, values, proceduresToday);
    setDraft({ ...draft, body: draft.body ? `${draft.body.trimEnd()}\n\n${text}` : text });
    setTemplateId("");
    setValues({});
  }

  const title = draft.noteId ? (parent ? "Edit addendum" : "Edit draft") : parent ? `Addendum to ${formatDate(parent.noteDate)} note` : "New note";

  return (
    <section className="card flex h-fit flex-col gap-3 p-4 xl:sticky xl:top-4">
      <h3 className="text-[13px] font-semibold">{title}</h3>
      {parent && <p className="max-h-24 overflow-auto rounded-md bg-bg px-3 py-2 text-[12px] whitespace-pre-wrap text-muted">{parent.body}</p>}
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="label" htmlFor="noteDate">Date</label>
          <input id="noteDate" type="date" className="input" max={today} value={draft.noteDate} onChange={(e) => setDraft({ ...draft, noteDate: e.target.value })} />
        </div>
        <div>
          <label className="label" htmlFor="noteProv">Provider</label>
          <select id="noteProv" className="input" value={draft.providerId ?? ""} onChange={(e) => setDraft({ ...draft, providerId: e.target.value ? Number(e.target.value) : null })}>
            <option value="">—</option>
            {providers.map((pr) => <option key={pr.id} value={pr.id}>{pr.name}</option>)}
          </select>
        </div>
      </div>

      {templates.length > 0 && (
        <div className="rounded-md border border-line p-3">
          <label className="label" htmlFor="tpl">Template</label>
          <select id="tpl" className="input" value={templateId} onChange={(e) => { setTemplateId(e.target.value ? Number(e.target.value) : ""); setValues({}); }}>
            <option value="">Pick a template…</option>
            {templates.map((t) => <option key={t.id} value={t.id}>{t.category ? `${t.category} — ` : ""}{t.name}</option>)}
          </select>
          {tpl && (
            <div className="mt-2 flex flex-col gap-2">
              {prompts.map((s) =>
                s.kind === "choice" ? (
                  <div key={s.key}>
                    <div className="label">{s.label}</div>
                    <div className="flex flex-wrap gap-1">
                      {s.options.map((o) => (
                        <button key={o} type="button" className={`btn btn-sm ${values[s.key] === o ? "btn-primary" : ""}`} onClick={() => setValues({ ...values, [s.key]: o })}>
                          {o}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : s.kind === "input" ? (
                  <div key={s.key}>
                    <label className="label" htmlFor={s.key}>{s.label}</label>
                    <input id={s.key} className="input" value={values[s.key] ?? ""} onChange={(e) => setValues({ ...values, [s.key]: e.target.value })} />
                  </div>
                ) : null,
              )}
              {segments.some((s) => s.kind === "procedures") && (
                <p className="text-[11px] text-muted">Procedures today: {proceduresToday.length ? proceduresToday.join("; ") : "none completed yet"}</p>
              )}
              <div className="flex items-center gap-2">
                <button type="button" className="btn btn-sm" onClick={insert}>Insert into note</button>
                {missing.length > 0 && <span className="text-[11px] text-warn">Not answered: {missing.join(", ")}</span>}
              </div>
            </div>
          )}
        </div>
      )}

      <div>
        <label className="label" htmlFor="noteBody">Note</label>
        <textarea id="noteBody" className="input min-h-56 font-[inherit] leading-relaxed" value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} placeholder="What was done, findings, patient response, next visit…" />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {canSign && <button className="btn btn-primary" disabled={pending || !draft.body.trim()} onClick={() => onSave(true)}>{pending ? "Saving…" : "Save & sign"}</button>}
        <button className={`btn ${canSign ? "" : "btn-primary"}`} disabled={pending || !draft.body.trim()} onClick={() => onSave(false)}>Save draft</button>
        <button className="btn" onClick={onCancel}>Cancel</button>
        {!canSign && <span className="text-[11px] text-muted">A dentist or hygienist signs drafts.</span>}
      </div>
    </section>
  );
}
