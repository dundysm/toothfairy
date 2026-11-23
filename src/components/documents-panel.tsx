"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { archiveDoc, editDocument, restoreDoc } from "@/app/document-actions";
import { formatDate } from "@/lib/dates";
import { DOC_CATEGORIES, guessCategory, sizeLabel, type DocCategory } from "@/lib/documents";

export type DocView = {
  id: number;
  category: string;
  title: string;
  filename: string;
  kind: "pdf" | "image" | "text" | "office";
  sizeBytes: number;
  hasPreview: boolean;
  documentDate: string;
  note: string | null;
  claimId: number | null;
  referralId: number | null;
  archivedAt: string | null;
  archiveReason: string | null;
  createdByName: string | null;
};
export type LinkOption = { id: number; label: string };

const ICON: Record<DocView["kind"], string> = { pdf: "PDF", image: "IMG", text: "TXT", office: "DOC" };
const catLabel = (c: string) => DOC_CATEGORIES[c as DocCategory] ?? c;

/**
 * Upload, list and view documents: for a patient (full), or just one claim's
 * or referral's (compact, with the link set on upload).
 */
export function DocumentsPanel(props: {
  patientId: number;
  docs: DocView[];
  today: string;
  canEdit: boolean;
  title?: string;
  compact?: boolean;
  defaultCategory?: DocCategory;
  link?: { claimId?: number; referralId?: number };
  claims?: LinkOption[];
  referrals?: LinkOption[];
  showArchivedToggle?: boolean;
}) {
  const { docs, canEdit, compact } = props;
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const [category, setCategory] = useState<DocCategory | "auto">(props.defaultCategory ?? "auto");
  const [docDate, setDocDate] = useState(props.today);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [open, setOpen] = useState<DocView | null>(null);
  const [filter, setFilter] = useState<string>("all");
  const [showArchived, setShowArchived] = useState(false);

  async function upload(files: FileList | File[]) {
    const list = [...files];
    if (!list.length) return;
    setBusy(true);
    setNotice(null);
    // with "auto", each file goes in the category its name suggests; files with the same guess go up together
    const groups = new Map<DocCategory, File[]>();
    for (const f of list) {
      const c = category === "auto" ? guessCategory(f.name) : category;
      groups.set(c, [...(groups.get(c) ?? []), f]);
    }
    let saved = 0;
    const failed: string[] = [];
    for (const [cat, fs] of groups) {
      const body = new FormData();
      body.set("patientId", String(props.patientId));
      body.set("category", cat);
      body.set("documentDate", docDate);
      if (props.link?.claimId) body.set("claimId", String(props.link.claimId));
      if (props.link?.referralId) body.set("referralId", String(props.link.referralId));
      for (const f of fs) body.append("file", f);
      try {
        const res = await fetch("/api/documents/upload", { method: "POST", body });
        const j = await res.json();
        if (res.ok) {
          saved += j.saved.length;
          failed.push(...(j.failed ?? []));
        } else failed.push(j.error ?? "Upload failed");
      } catch {
        failed.push("Upload failed: check the connection");
      }
    }
    setBusy(false);
    setNotice(failed.length ? { ok: saved > 0, text: `${saved ? `Saved ${saved}. ` : ""}${failed.join("; ")}` } : { ok: true, text: `Saved ${saved} document${saved === 1 ? "" : "s"}.` });
    if (input.current) input.current.value = "";
    if (camera.current) camera.current.value = "";
    router.refresh();
  }

  const visible = docs.filter((d) => (showArchived ? true : !d.archivedAt) && (filter === "all" || d.category === filter));
  const cats = [...new Set(docs.filter((d) => showArchived || !d.archivedAt).map((d) => d.category))];
  const archivedCount = docs.filter((d) => d.archivedAt).length;

  return (
    <div
      className={`card overflow-hidden ${drag ? "ring-2 ring-accent" : ""}`}
      onDragOver={(e) => {
        if (!canEdit) return;
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        if (!canEdit) return;
        e.preventDefault();
        setDrag(false);
        upload(e.dataTransfer.files);
      }}
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
        <h2 className="text-[13px] font-semibold">{props.title ?? "Documents"}</h2>
        {!compact && cats.length > 1 && (
          <select className="input w-auto py-0.5 text-[12px]" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Show">
            <option value="all">All ({docs.filter((d) => showArchived || !d.archivedAt).length})</option>
            {cats.map((c) => <option key={c} value={c}>{catLabel(c)}</option>)}
          </select>
        )}
        {props.showArchivedToggle && archivedCount > 0 && (
          <label className="flex items-center gap-1 text-[12px] text-muted">
            <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Archived ({archivedCount})
          </label>
        )}
        {canEdit && (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {!compact && (
              <>
                <select className="input w-auto py-0.5 text-[12px]" value={category} onChange={(e) => setCategory(e.target.value as DocCategory | "auto")} aria-label="Category for new files">
                  <option value="auto">Category from file name</option>
                  {Object.entries(DOC_CATEGORIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
                <input type="date" className="input w-auto py-0.5 text-[12px]" value={docDate} max={props.today} onChange={(e) => setDocDate(e.target.value || props.today)} aria-label="Document date" title="Date on the document" />
              </>
            )}
            <input ref={input} type="file" multiple className="hidden" accept=".pdf,.jpg,.jpeg,.png,.gif,.webp,.tif,.tiff,.heic,.doc,.docx,.xls,.xlsx,.txt,.csv" onChange={(e) => e.target.files && upload(e.target.files)} />
            <input ref={camera} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => e.target.files && upload(e.target.files)} />
            <button className="btn btn-sm sm:hidden" disabled={busy} onClick={() => camera.current?.click()}>Take photo</button>
            <button className="btn btn-sm" disabled={busy} onClick={() => input.current?.click()}>{busy ? "Uploading…" : compact ? "+ Attach" : "+ Add files"}</button>
          </div>
        )}
      </div>
      {notice && <p className={`px-4 pt-2 text-[12.5px] ${notice.ok ? "text-accent" : "text-danger"}`}>{notice.text}</p>}

      {visible.length ? (
        <ul className={compact ? "divide-y divide-line" : "grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3 p-4"}>
          {visible.map((d) =>
            compact ? (
              <li key={d.id} className="flex items-center gap-2 px-4 py-2 text-[12.5px]">
                <span className="rounded bg-bg px-1 text-[9.5px] font-semibold text-muted">{ICON[d.kind]}</span>
                <button className="flex-1 truncate text-left hover:underline" onClick={() => setOpen(d)}>{d.title}</button>
                <span className="text-muted">{catLabel(d.category)} · {formatDate(d.documentDate, { month: "short", day: "numeric", year: "numeric" })}</span>
              </li>
            ) : (
              <li key={d.id}>
                <button className={`flex w-full flex-col overflow-hidden rounded-md border border-line bg-panel text-left hover:border-accent/60 ${d.archivedAt ? "opacity-50" : ""}`} onClick={() => setOpen(d)}>
                  <div className="flex h-28 items-center justify-center bg-bg">
                    {d.hasPreview ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={`/api/documents/${d.id}?v=thumb`} alt="" className="max-h-28 max-w-full object-contain" />
                    ) : (
                      <span className="rounded border border-line bg-panel px-2 py-1 text-[11px] font-semibold text-muted">{ICON[d.kind]}</span>
                    )}
                  </div>
                  <div className="px-2 py-1.5">
                    <div className="truncate text-[12.5px] font-medium">{d.title}</div>
                    <div className="truncate text-[11px] text-muted">{catLabel(d.category)} · {formatDate(d.documentDate, { month: "short", day: "numeric", year: "numeric" })}</div>
                    {(d.claimId || d.referralId) && <div className="text-[10.5px] text-accent">{d.claimId ? `Claim #${d.claimId}` : "Referral report"}</div>}
                  </div>
                </button>
              </li>
            ),
          )}
        </ul>
      ) : (
        <p className="px-4 py-6 text-center text-[12.5px] text-muted">{canEdit ? (compact ? "Nothing attached." : "No documents yet. Drop files here or use + Add files.") : "No documents."}</p>
      )}

      {open && <DocViewer d={open} today={props.today} canEdit={canEdit} claims={props.claims} referrals={props.referrals} onClose={() => setOpen(null)} />}
    </div>
  );
}

function DocViewer({ d, today, canEdit, claims, referrals, onClose }: { d: DocView; today: string; canEdit: boolean; claims?: LinkOption[]; referrals?: LinkOption[]; onClose: () => void }) {
  const [f, setF] = useState({ title: d.title, category: d.category, documentDate: d.documentDate, note: d.note ?? "", claimId: d.claimId, referralId: d.referralId });
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const viewable = d.kind === "pdf" || (d.kind === "image" && d.hasPreview);
  const run = (fn: () => Promise<{ ok: true } | { ok: false; error: string }>, after?: () => void) =>
    start(async () => {
      const r = await fn();
      if (r.ok) after?.();
      else setError(r.error);
    });

  return (
    <div className="fixed inset-0 z-50 flex bg-black/50 p-6" onMouseDown={onClose}>
      <div onMouseDown={(e) => e.stopPropagation()} className="card mx-auto flex h-full w-full max-w-6xl overflow-hidden shadow-xl">
        <div className="flex min-w-0 flex-1 items-center justify-center bg-bg">
          {viewable ? (
            d.kind === "pdf" ? (
              <iframe title={d.title} src={`/api/documents/${d.id}?v=view`} className="h-full w-full border-0" />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={`/api/documents/${d.id}?v=view`} alt={d.title} className="max-h-full max-w-full object-contain" />
            )
          ) : (
            <div className="text-center text-[13px] text-muted">
              <p>This file can&apos;t be shown here{d.kind === "image" ? " (the image format couldn't be converted)" : ""}.</p>
              <a className="btn btn-sm mt-2" href={`/api/documents/${d.id}?v=download`}>Download {d.filename}</a>
            </div>
          )}
        </div>
        <div className="flex w-80 shrink-0 flex-col gap-3 overflow-auto border-l border-line p-4 text-[13px]">
          <div className="flex items-start">
            <h2 className="flex-1 font-semibold">{d.title}</h2>
            <button className="text-muted hover:text-ink" onClick={onClose} aria-label="Close">✕</button>
          </div>
          <div className="text-[12px] text-muted">
            {d.filename} · {sizeLabel(d.sizeBytes)}
            {d.createdByName && <div>Added by {d.createdByName}</div>}
            {d.archivedAt && <div className="text-warn">Archived{d.archiveReason ? `: ${d.archiveReason}` : ""}</div>}
          </div>
          <a className="btn btn-sm w-fit" href={`/api/documents/${d.id}?v=download`}>Download original</a>
          {canEdit ? (
            <>
              <label className="flex flex-col gap-1">
                <span className="label">Title</span>
                <input className="input" value={f.title} maxLength={120} onChange={(e) => setF({ ...f, title: e.target.value })} />
              </label>
              <label className="flex flex-col gap-1">
                <span className="label">Category</span>
                <select className="input" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
                  {Object.entries(DOC_CATEGORIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="label">Date on the document</span>
                <input type="date" className="input" value={f.documentDate} max={today} onChange={(e) => setF({ ...f, documentDate: e.target.value })} />
              </label>
              {claims && claims.length > 0 && (
                <label className="flex flex-col gap-1">
                  <span className="label">For claim</span>
                  <select className="input" value={f.claimId ?? ""} onChange={(e) => setF({ ...f, claimId: Number(e.target.value) || null })}>
                    <option value="">None</option>
                    {claims.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                  </select>
                </label>
              )}
              {referrals && referrals.length > 0 && (
                <label className="flex flex-col gap-1">
                  <span className="label">For referral</span>
                  <select className="input" value={f.referralId ?? ""} onChange={(e) => setF({ ...f, referralId: Number(e.target.value) || null })}>
                    <option value="">None</option>
                    {referrals.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
                  </select>
                </label>
              )}
              <label className="flex flex-col gap-1">
                <span className="label">Note</span>
                <textarea className="input min-h-14" value={f.note} maxLength={500} onChange={(e) => setF({ ...f, note: e.target.value })} />
              </label>
              {error && <p className="text-danger">{error}</p>}
              {saved && <p className="text-accent">Saved.</p>}
              <div className="flex flex-wrap gap-2">
                <button className="btn btn-primary btn-sm" disabled={pending} onClick={() => { setSaved(false); run(() => editDocument(d.id, f), () => setSaved(true)); }}>Save</button>
                {d.archivedAt ? (
                  <button className="btn btn-sm" disabled={pending} onClick={() => run(() => restoreDoc(d.id), onClose)}>Restore</button>
                ) : (
                  <button
                    className="btn btn-sm"
                    disabled={pending}
                    onClick={() => {
                      const reason = window.prompt("Archive this document? It's kept, just hidden. Reason (optional):");
                      if (reason !== null) run(() => archiveDoc(d.id, reason), onClose);
                    }}
                  >
                    Archive
                  </button>
                )}
              </div>
            </>
          ) : (
            <div className="space-y-1">
              <div>{catLabel(d.category)}</div>
              <div>{formatDate(d.documentDate)}</div>
              {d.note && <div className="text-muted">{d.note}</div>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** One small button that uploads a file straight onto a claim or referral (e.g. the specialist's report). */
export function QuickAttach({ patientId, referralId, claimId, category, label, today }: { patientId: number; referralId?: number; claimId?: number; category: DocCategory; label: string; today: string }) {
  const router = useRouter();
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function send(files: FileList) {
    if (!files.length) return;
    setBusy(true);
    setError(null);
    const body = new FormData();
    body.set("patientId", String(patientId));
    body.set("category", category);
    body.set("documentDate", today);
    if (referralId) body.set("referralId", String(referralId));
    if (claimId) body.set("claimId", String(claimId));
    for (const f of files) body.append("file", f);
    const res = await fetch("/api/documents/upload", { method: "POST", body }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) setError(j.error ?? "Upload failed");
    else if (j.failed?.length) setError(j.failed.join("; "));
    if (ref.current) ref.current.value = "";
    router.refresh();
  }
  return (
    <>
      <input ref={ref} type="file" multiple className="hidden" accept=".pdf,.jpg,.jpeg,.png,.gif,.webp,.tif,.tiff,.heic,.doc,.docx" onChange={(e) => e.target.files && send(e.target.files)} />
      <button className="text-accent underline" disabled={busy} onClick={() => ref.current?.click()}>{busy ? "Uploading…" : label}</button>
      {error && <span className="text-danger">{error}</span>}
    </>
  );
}
