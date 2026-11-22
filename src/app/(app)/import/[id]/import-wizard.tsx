"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { checkImport, loadSampleExport, removeImportFile, runImportNow, saveImportMapping, saveReconcileTotals, setImportOptions, undoImportNow } from "@/app/import-actions";
import { csvCell } from "@/lib/csv";
import { formatDate } from "@/lib/dates";
import { ENTITIES, missingRequired, templateHeader, type EntityKey } from "@/lib/import/fields";
import type { Issue } from "@/lib/import/plan";
import { money, parseMoney } from "@/lib/money";

const ORDER: EntityKey[] = ["patients", "providers", "insurance", "fees", "procedures", "appointments", "ledger", "balances", "recall", "notes"];

export type WizardReport = {
  checkedAt?: string;
  ledgerMode: "history" | "balance" | "none";
  counts: Record<string, { rows: number; ok: number }>;
  errors: Issue[];
  warnings: Issue[];
  totals: Record<string, number>;
};

type FileInfo = { entity: EntityKey; filename: string; rowCount: number; headers: string[]; mapping: Record<string, number | null>; preview: string[][]; uploadedAt: string };

type Reconcile = {
  patients: number;
  activePatients: number;
  families: number;
  providers: number;
  futureAppointments: number;
  pastAppointments: number;
  procedures: { completed: number; planned: number; existing: number; condition: number };
  coverage: number;
  recalls: number;
  notes: number;
  aging: { current: number; d31_60: number; d61_90: number; over90: number; credit: number; balance: number };
  mismatches: { guarantorId: number; want: number; got: number; name: string; chartNo: string }[];
  expectedCount: number;
};

export function ImportWizard(props: {
  batch: { id: number; status: string; options: { ledgerMode: string; cutoverDate: string; closeBooks: boolean }; report: WizardReport | null; reconcile: Record<string, string>; importedAt: string | null };
  files: FileInfo[];
  reconcile: Reconcile | null;
  blockers: string[];
  devSample: boolean;
  today: string;
}) {
  const { batch, files, reconcile, blockers } = props;
  const router = useRouter();
  const [pending, start] = useTransition();
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const draft = batch.status === "draft";
  const report = batch.report;
  const fileFor = (e: EntityKey) => files.find((f) => f.entity === e);
  const unmapped = files.filter((f) => missingRequired(f.entity, f.mapping).length);

  const act = (fn: () => Promise<{ ok: boolean; error?: string; message?: string }>) =>
    start(async () => {
      const r = await fn();
      setNotice(r.ok ? (r.message ? { ok: true, text: r.message } : null) : { ok: false, text: r.error ?? "Something went wrong" });
    });

  const canImport = draft && !!report?.checkedAt && report.errors.length === 0 && files.length > 0;

  return (
    <div className="mt-2 flex max-w-5xl flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-[17px] font-semibold tracking-tight">Dentrix import #{batch.id}</h1>
        <span className={`chip ${batch.status === "imported" ? "bg-accent-soft text-accent" : "bg-slate-100 text-slate-700"}`}>
          {batch.status === "imported" ? `Imported ${batch.importedAt}` : batch.status === "undone" ? "Undone" : "Draft — nothing imported yet"}
        </span>
      </div>
      {notice && (
        <div className={`rounded-md border px-3 py-2 text-[13px] ${notice.ok ? "border-accent/30 bg-accent-soft text-accent" : "border-danger/30 bg-danger-soft text-danger"}`}>
          {notice.text} <button className="ml-2 underline" onClick={() => setNotice(null)}>dismiss</button>
        </div>
      )}

      {/* 1. files */}
      <section className="card overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
          <h2 className="text-[13px] font-semibold">1 · Export files</h2>
          <span className="text-xs text-muted">CSV, tab- or pipe-separated. Patients first; everything else refers to patients by their Dentrix ID.</span>
          {draft && props.devSample && !files.length && (
            <button className="btn btn-sm ml-auto" disabled={pending} onClick={() => act(() => loadSampleExport(batch.id))}>Load the sample export (dev)</button>
          )}
        </div>
        <ul className="divide-y divide-line">
          {ORDER.map((e) => (
            <FileRow key={e} entity={e} file={fileFor(e)} batchId={batch.id} draft={draft} other={e === "ledger" ? fileFor("balances") : e === "balances" ? fileFor("ledger") : undefined} onError={(t) => setNotice({ ok: false, text: t })} onDone={() => router.refresh()} />
          ))}
        </ul>
      </section>

      {/* 2. options */}
      {draft && (
        <section className="card flex flex-wrap items-end gap-4 p-4">
          <div>
            <h2 className="text-[13px] font-semibold">2 · Conversion day</h2>
            <p className="text-xs text-muted">Balance-forward amounts are aged from this date. The day before it can be locked so nobody posts into Dentrix history by mistake.</p>
          </div>
          <OptionsForm batchId={batch.id} cutoverDate={batch.options.cutoverDate} closeBooks={batch.options.closeBooks} onError={(t) => setNotice({ ok: false, text: t })} />
        </section>
      )}

      {/* 3. check */}
      {draft && (
        <section className="card p-4">
          <div className="flex flex-wrap items-center gap-3">
            <div>
              <h2 className="text-[13px] font-semibold">3 · Check</h2>
              <p className="text-xs text-muted">Reads every row and tells you what would happen. Nothing is written.</p>
            </div>
            <button className="btn btn-primary ml-auto" disabled={pending || !files.length || unmapped.length > 0} onClick={() => act(() => checkImport(batch.id))}>
              {pending ? "Working…" : report?.checkedAt ? "Check again" : "Check"}
            </button>
          </div>
          {unmapped.length > 0 && <p className="mt-2 text-[12px] text-warn">Match the required columns for: {unmapped.map((f) => ENTITIES[f.entity].label).join(", ")}.</p>}
          {report?.checkedAt && <CheckReport report={report} />}
        </section>
      )}

      {/* 4. import */}
      {draft && (
        <section className="card flex flex-wrap items-center gap-3 p-4">
          <div>
            <h2 className="text-[13px] font-semibold">4 · Import</h2>
            <p className="text-xs text-muted">
              {canImport
                ? `Writes ${report!.totals.patients} patients and everything with them in one step. You can undo it until the practice starts using the imported records.`
                : report?.checkedAt && report.errors.length
                  ? "Fix the problems Check found first."
                  : "Run Check first."}
            </p>
          </div>
          <button
            className="btn btn-primary ml-auto"
            disabled={pending || !canImport}
            onClick={() => {
              if (window.confirm(`Import ${report!.totals.patients} patients, ${report!.totals.appointments} appointments and ${report!.totals.ledger + report!.totals.balances} ledger lines from Dentrix?`)) act(() => runImportNow(batch.id));
            }}
          >
            {pending ? "Importing…" : "Import"}
          </button>
        </section>
      )}

      {/* after: reconcile + undo */}
      {batch.status === "imported" && reconcile && (
        <ReconcilePanel batchId={batch.id} rec={reconcile} saved={batch.reconcile} ledgerMode={report?.ledgerMode ?? "none"} onError={(t) => setNotice({ ok: false, text: t })} />
      )}
      {batch.status === "imported" && (
        <section className="card flex flex-wrap items-center gap-3 p-4">
          <div>
            <h2 className="text-[13px] font-semibold">Undo this import</h2>
            <p className="text-xs text-muted">
              {blockers.length ? `Not available: the practice has already added ${blockers.join(", ")} for imported patients.` : "Removes every record this import created and restores practice settings. Use it to fix the export and import again before go-live."}
            </p>
          </div>
          <button
            className="btn btn-danger ml-auto"
            disabled={pending || blockers.length > 0}
            onClick={() => {
              if (window.confirm("Remove everything this import created? This can't be reversed (you can import again).")) act(() => undoImportNow(batch.id));
            }}
          >
            {pending ? "Undoing…" : "Undo import"}
          </button>
        </section>
      )}
      {batch.status === "undone" && (
        <p className="text-[13px] text-muted">This import was undone. <Link className="text-accent underline" href="/import">Start a new one</Link> to try again.</p>
      )}
    </div>
  );
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function FileRow({ entity, file, batchId, draft, other, onError, onDone }: { entity: EntityKey; file?: FileInfo; batchId: number; draft: boolean; other?: FileInfo; onError: (t: string) => void; onDone: () => void }) {
  const def = ENTITIES[entity];
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const missing = file ? missingRequired(entity, file.mapping) : [];

  async function upload(f: File) {
    setBusy(true);
    const form = new FormData();
    form.set("entity", entity);
    form.set("file", f);
    try {
      const res = await fetch(`/api/import/${batchId}/files`, { method: "POST", body: form });
      const body = await res.json();
      if (!res.ok) onError(body.error ?? "Upload failed");
      else {
        setOpen(true);
        onDone();
      }
    } catch {
      onError("Upload failed — check the connection and try again");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-56 flex-1">
          <div className="text-[13px] font-medium">{def.label}</div>
          <div className="text-[12px] text-muted">{def.description}</div>
        </div>
        {file ? (
          <div className="text-right text-[12px]">
            <div className="font-medium">{file.filename}</div>
            <div className={missing.length ? "text-warn" : "text-muted"}>
              {file.rowCount.toLocaleString()} rows · {missing.length ? `match ${missing.join(", ")}` : `${Object.values(file.mapping).filter((v) => v != null).length} of ${def.fields.length} columns matched`}
            </div>
          </div>
        ) : (
          <span className="text-[12px] text-muted">{other ? `Not needed — using ${ENTITIES[other.entity].label.toLowerCase()}` : "Not uploaded"}</span>
        )}
        <div className="flex gap-1">
          {file && <button className="btn btn-sm" onClick={() => setOpen((o) => !o)}>{open ? "Hide columns" : "Columns"}</button>}
          {draft && (
            <>
              <input ref={input} type="file" accept=".csv,.txt,.tsv,text/csv" className="hidden" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} aria-label={`Upload ${def.label}`} />
              <button className="btn btn-sm" disabled={busy} onClick={() => input.current?.click()}>{busy ? "Uploading…" : file ? "Replace" : "Upload"}</button>
              {file && <button className="btn btn-sm" disabled={pending} onClick={() => start(async () => { const r = await removeImportFile(batchId, entity); if (!r.ok) onError(r.error); })}>Remove</button>}
              {!file && <button className="btn btn-sm" title="A CSV with our column headings" onClick={() => download(`${entity}-template.csv`, templateHeader(entity) + "\n")}>Template</button>}
            </>
          )}
        </div>
      </div>
      {file && open && <MappingTable entity={entity} file={file} batchId={batchId} draft={draft} onError={onError} />}
    </li>
  );
}

function MappingTable({ entity, file, batchId, draft, onError }: { entity: EntityKey; file: FileInfo; batchId: number; draft: boolean; onError: (t: string) => void }) {
  const [mapping, setMapping] = useState(file.mapping);
  const [pending, start] = useTransition();
  const def = ENTITIES[entity];
  const used = new Map<number, string>();
  for (const [k, v] of Object.entries(mapping)) if (v != null) used.set(v, k);
  const change = (key: string, v: number | null) => {
    const next = { ...mapping, [key]: v };
    setMapping(next);
    start(async () => {
      const r = await saveImportMapping(batchId, entity, next);
      if (!r.ok) onError(r.error);
    });
  };
  const unusedHeaders = file.headers.map((h, i) => ({ h, i })).filter(({ i }) => !used.has(i));
  return (
    <div className="mt-3 overflow-x-auto rounded-md border border-line">
      <table className="table">
        <thead>
          <tr><th>Toothfairy field</th><th>Column in your file</th><th>Sample values</th></tr>
        </thead>
        <tbody>
          {def.fields.map((f) => {
            const idx = mapping[f.key];
            return (
              <tr key={f.key} className={f.required && idx == null ? "bg-warn-soft/50" : ""}>
                <td className="min-w-52">
                  <div className="font-medium">{f.label}{f.required && <span className="text-danger"> *</span>}</div>
                  {f.hint && <div className="text-[11px] text-muted">{f.hint}</div>}
                </td>
                <td className="min-w-60">
                  <select className="input py-1" value={idx ?? ""} disabled={!draft || pending} onChange={(e) => change(f.key, e.target.value === "" ? null : Number(e.target.value))} aria-label={`Column for ${f.label}`}>
                    <option value="">— not in file —</option>
                    {file.headers.map((h, i) => (
                      <option key={i} value={i}>{h || `(column ${i + 1})`}{used.has(i) && used.get(i) !== f.key ? " (used)" : ""}</option>
                    ))}
                  </select>
                </td>
                <td className="max-w-0 w-full">
                  <div className="truncate text-[12px] text-muted">{idx == null ? "" : file.preview.map((r) => r[idx]).filter(Boolean).join(" · ") || "(blank in first rows)"}</div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {unusedHeaders.length > 0 && <p className="border-t border-line px-3 py-2 text-[11px] text-muted">Not imported: {unusedHeaders.map(({ h }) => h || "(blank heading)").join(", ")}</p>}
    </div>
  );
}

function OptionsForm({ batchId, cutoverDate, closeBooks, onError }: { batchId: number; cutoverDate: string; closeBooks: boolean; onError: (t: string) => void }) {
  const [d, setD] = useState(cutoverDate);
  const [c, setC] = useState(closeBooks);
  const [pending, start] = useTransition();
  const save = (nd: string, nc: boolean) =>
    start(async () => {
      const r = await setImportOptions(batchId, { cutoverDate: nd, closeBooks: nc });
      if (!r.ok) onError(r.error);
    });
  return (
    <div className="ml-auto flex flex-wrap items-center gap-4 text-[13px]">
      <label className="flex items-center gap-2">
        Conversion day
        <input type="date" className="input w-40 py-1" value={d} disabled={pending} onChange={(e) => { setD(e.target.value); if (e.target.value) save(e.target.value, c); }} />
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={c} disabled={pending} onChange={(e) => { setC(e.target.checked); save(d, e.target.checked); }} />
        Lock the books through the day before
      </label>
    </div>
  );
}

const TOTAL_LABELS: [string, string][] = [
  ["patients", "Patients"],
  ["families", "Families"],
  ["providers", "New providers"],
  ["coverage", "Insurance coverages"],
  ["newCodes", "New procedure codes"],
  ["procedures", "Procedures"],
  ["appointments", "Appointments"],
  ["ledger", "Ledger lines"],
  ["balances", "Balance-forward accounts"],
  ["recalls", "Recall due dates"],
  ["notes", "Clinical notes"],
];

function IssueList({ title, issues, tone }: { title: string; issues: Issue[]; tone: "danger" | "warn" }) {
  if (!issues.length) return null;
  return (
    <div className="mt-3">
      <h3 className={`text-[12px] font-semibold ${tone === "danger" ? "text-danger" : "text-warn"}`}>{title}</h3>
      <ul className="mt-1 divide-y divide-line rounded-md border border-line">
        {issues.map((i, k) => (
          <li key={k} className="flex gap-3 px-3 py-1.5 text-[12px]">
            <span className="w-28 shrink-0 text-muted">{i.entity === "general" ? "General" : ENTITIES[i.entity].label}</span>
            <span className="flex-1">{i.message}</span>
            <span className="shrink-0 text-right text-muted">
              {i.lines.length ? `row${i.lines.length > 1 ? "s" : ""} ${i.lines.slice(0, 6).join(", ")}${i.count > 6 ? ` … (${i.count} in all)` : ""}` : i.count > 1 ? `${i.count}×` : ""}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function CheckReport({ report }: { report: WizardReport }) {
  const exportIssues = () => {
    const lines = ["severity,file,message,count,rows"];
    for (const [sev, list] of [["error", report.errors], ["warning", report.warnings]] as const) {
      for (const i of list) lines.push([sev, i.entity, i.message, i.count, i.lines.join(" ")].map(csvCell).join(","));
    }
    download("import-check.csv", lines.join("\n") + "\n");
  };
  return (
    <div className="mt-3">
      <div className={`rounded-md px-3 py-2 text-[13px] ${report.errors.length ? "bg-danger-soft text-danger" : "bg-accent-soft text-accent"}`}>
        {report.errors.length ? `${report.errors.length} problem${report.errors.length === 1 ? "" : "s"} must be fixed before importing.` : "Ready to import."}{" "}
        {report.warnings.length ? `${report.warnings.length} thing${report.warnings.length === 1 ? "" : "s"} to review.` : ""}
        <span className="ml-1 text-[11px] opacity-80">Checked {new Date(report.checkedAt!).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}</span>
        {(report.errors.length > 0 || report.warnings.length > 0) && <button className="ml-2 text-[12px] underline" onClick={exportIssues}>Download list</button>}
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {TOTAL_LABELS.filter(([k]) => report.totals[k]).map(([k, label]) => (
          <div key={k} className="rounded-md bg-bg px-3 py-2">
            <dt className="text-[11px] text-muted">{label}</dt>
            <dd className="text-[15px] font-semibold tabular-nums">{report.totals[k].toLocaleString()}</dd>
          </div>
        ))}
        <div className="rounded-md bg-bg px-3 py-2">
          <dt className="text-[11px] text-muted">{report.ledgerMode === "history" ? "A/R from ledger history" : report.ledgerMode === "balance" ? "A/R from balances" : "A/R"}</dt>
          <dd className="text-[15px] font-semibold tabular-nums">{money(report.totals.arCents ?? 0)}</dd>
        </div>
      </dl>
      <IssueList title="Must fix" issues={report.errors} tone="danger" />
      <IssueList title="Review" issues={report.warnings} tone="warn" />
    </div>
  );
}

function ReconcilePanel({ batchId, rec, saved, ledgerMode, onError }: { batchId: number; rec: Reconcile; saved: Record<string, string>; ledgerMode: string; onError: (t: string) => void }) {
  const [vals, setVals] = useState<Record<string, string>>(saved);
  const [pending, start] = useTransition();
  const rows: { key: string; label: string; ours: number; isMoney?: boolean }[] = [
    { key: "activePatients", label: "Active patients", ours: rec.activePatients },
    { key: "patients", label: "All people (incl. non-patients, inactive)", ours: rec.patients },
    { key: "futureAppointments", label: "Future appointments", ours: rec.futureAppointments },
    { key: "ar", label: "Total A/R (accounts receivable)", ours: rec.aging.balance, isMoney: true },
    { key: "current", label: "0-30 days", ours: rec.aging.current, isMoney: true },
    { key: "d31", label: "31-60 days", ours: rec.aging.d31_60, isMoney: true },
    { key: "d61", label: "61-90 days", ours: rec.aging.d61_90, isMoney: true },
    { key: "d91", label: "Over 90 days", ours: rec.aging.over90, isMoney: true },
  ];
  const parse = (r: (typeof rows)[number], v: string) => {
    if (!v.trim()) return null;
    if (r.isMoney) return parseMoney(v);
    const n = Number(v.replace(/,/g, ""));
    return Number.isFinite(n) ? n : null;
  };
  return (
    <section className="card overflow-hidden">
      <div className="border-b border-line px-4 py-2.5">
        <h2 className="text-[13px] font-semibold">Compare with Dentrix</h2>
        <p className="text-xs text-muted">Type the totals from the Dentrix reports you printed on conversion day. Anything that doesn&apos;t match is worth explaining before go-live.</p>
      </div>
      <table className="table">
        <thead>
          <tr><th>Total</th><th className="text-right">Toothfairy</th><th className="w-44">Dentrix</th><th>Difference</th></tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const theirs = parse(r, vals[r.key] ?? "");
            const diff = theirs == null || Number.isNaN(theirs) ? null : r.ours - theirs;
            return (
              <tr key={r.key}>
                <td>{r.label}</td>
                <td className="text-right tabular-nums">{r.isMoney ? money(r.ours) : r.ours.toLocaleString()}</td>
                <td>
                  <input className="input py-1 text-right tabular-nums" inputMode="decimal" value={vals[r.key] ?? ""} placeholder={r.isMoney ? "$0.00" : "0"} onChange={(e) => setVals((v) => ({ ...v, [r.key]: e.target.value }))} aria-label={`Dentrix ${r.label}`} />
                </td>
                <td className="text-[12px]">
                  {diff == null ? <span className="text-muted">—</span> : diff === 0 ? <span className="font-medium text-accent">✓ matches</span> : <span className="font-medium text-danger">{r.isMoney ? money(diff) : diff > 0 ? `+${diff}` : diff} off</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="flex items-center gap-3 border-t border-line px-4 py-2.5">
        <span className="text-[12px] text-muted">
          Also imported: {rec.families} families, {rec.providers} providers, {rec.procedures.completed} completed / {rec.procedures.planned} planned / {rec.procedures.existing} existing procedures, {rec.coverage} coverages, {rec.recalls} recalls, {rec.notes} notes, {rec.pastAppointments} past appointments.
        </span>
        <button className="btn btn-sm ml-auto" disabled={pending} onClick={() => start(async () => { const r = await saveReconcileTotals(batchId, vals); if (!r.ok) onError(r.error); })}>
          {pending ? "Saving…" : "Save totals"}
        </button>
      </div>
      {ledgerMode !== "none" && (
        <div className="border-t border-line">
          <h3 className="px-4 pt-3 text-[13px] font-semibold">Family balances</h3>
          {rec.expectedCount === 0 ? (
            <p className="px-4 pb-3 text-[12px] text-muted">The patients file had no family balance column, so balances can only be checked against the totals above.</p>
          ) : rec.mismatches.length === 0 ? (
            <p className="px-4 pb-3 text-[12px] text-accent">All {rec.expectedCount} family balances match the patients file. ✓</p>
          ) : (
            <>
              <p className="px-4 text-[12px] text-muted">{rec.mismatches.length} of {rec.expectedCount} families don&apos;t match the balance in the patients file:</p>
              <table className="table mt-1">
                <thead>
                  <tr><th>Guarantor</th><th className="text-right">Patients file</th><th className="text-right">Toothfairy ledger</th><th className="text-right">Difference</th><th /></tr>
                </thead>
                <tbody>
                  {rec.mismatches.map((m) => (
                    <tr key={m.guarantorId}>
                      <td>{m.name} <span className="text-[11px] text-muted">#{m.chartNo}</span></td>
                      <td className="text-right tabular-nums">{money(m.want)}</td>
                      <td className="text-right tabular-nums">{money(m.got)}</td>
                      <td className="text-right font-medium text-danger tabular-nums">{money(m.got - m.want)}</td>
                      <td className="text-right"><Link className="text-xs text-accent underline" href={`/patients/${m.guarantorId}?tab=ledger`}>Ledger</Link></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </div>
      )}
      <p className="border-t border-line px-4 py-2 text-[11px] text-muted">Totals are as of {formatDate(new Date().toISOString().slice(0, 10))}; activity posted after the import changes them.</p>
    </section>
  );
}
