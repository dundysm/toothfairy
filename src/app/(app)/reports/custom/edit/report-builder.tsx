"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { deleteCustomReport, runCustomReport, saveCustomReport } from "@/app/report-actions";
import type { ReportResult } from "@/db/report-builder";
import {
  AGGS,
  AGGS_FOR,
  DATE_PRESETS,
  describeFilter,
  displayValue,
  fieldOf,
  isSummary,
  NO_VALUE,
  OPS,
  OPS_FOR,
  SOURCES,
  type Agg,
  type FieldDef,
  type Op,
  type ReportSpec,
  type SourceKey,
  type SpecFilter,
} from "@/lib/report-builder";
import { formatDate } from "@/lib/dates";

type Initial = { id: number | null; name: string; description: string; spec: ReportSpec; from: string | null };

export function ReportBuilder({ initial, firstRun, allowed, today, practiceName }: { initial: Initial; firstRun: { result: ReportResult | null; error: string | null }; allowed: SourceKey[]; today: string; practiceName: string }) {
  const router = useRouter();
  const [id, setId] = useState(initial.id);
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description);
  const [spec, setSpec] = useState<ReportSpec>(initial.spec);
  const [result, setResult] = useState<ReportResult | null>(firstRun.result);
  const [ranSpec, setRanSpec] = useState<string | null>(firstRun.result ? JSON.stringify(initial.spec) : null);
  const [error, setError] = useState<string | null>(firstRun.error);
  const [notice, setNotice] = useState<string | null>(null);
  const [running, startRun] = useTransition();
  const [saving, startSave] = useTransition();
  const csvForm = useRef<HTMLFormElement>(null);
  const src = SOURCES[spec.source];
  const summary = isSummary(spec);
  const stale = ranSpec !== JSON.stringify(spec);

  function run(s: ReportSpec = spec) {
    setError(null);
    startRun(async () => {
      const r = await runCustomReport(s);
      if (r.ok) {
        setResult(r.result);
        setRanSpec(JSON.stringify(s));
      } else setError(r.error);
    });
  }

  const update = (patch: Partial<ReportSpec>) => setSpec((cur) => ({ ...cur, ...patch }));
  function changeSource(k: SourceKey) {
    const next: ReportSpec = { source: k, columns: SOURCES[k].defaultColumns.map((field) => ({ field })), filters: [], sort: [] };
    setSpec(next);
    run(next);
  }

  function save(asNew: boolean) {
    setError(null);
    startSave(async () => {
      const r = await saveCustomReport(asNew ? null : id, asNew && name === initial.name && id ? `${name} (copy)` : name, description || null, spec);
      if (!r.ok) return setError(r.error);
      setNotice("Saved.");
      if (r.id !== id) {
        setId(r.id);
        router.replace(`/reports/custom/edit?id=${r.id}`);
      }
    });
  }

  function remove() {
    if (!id || !confirm(`Delete the saved report "${name}"? This only removes the report, not any data.`)) return;
    startSave(async () => {
      const r = await deleteCustomReport(id);
      if (!r.ok) return setError(r.error);
      router.push("/reports/custom");
    });
  }

  function downloadCsv() {
    const f = csvForm.current!;
    (f.elements.namedItem("spec") as HTMLInputElement).value = JSON.stringify(spec);
    (f.elements.namedItem("name") as HTMLInputElement).value = name || src.label;
    f.submit();
  }

  const filterText = spec.filters.map((f) => describeFilter(spec.source, f, today)).filter(Boolean);

  return (
    <div className="flex flex-col gap-3">
      <form ref={csvForm} method="post" action="/api/reports/csv" className="hidden">
        <input type="hidden" name="spec" />
        <input type="hidden" name="name" />
      </form>

      <div className="flex flex-wrap items-end gap-2 print:hidden">
        <div className="min-w-64 flex-1">
          <label className="label" htmlFor="rname">Report name</label>
          <input id="rname" className="input w-full" value={name} placeholder={`${src.label} report`} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="min-w-64 flex-[2]">
          <label className="label" htmlFor="rdesc">Description (optional)</label>
          <input id="rdesc" className="input w-full" value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <button className="btn btn-primary" disabled={running} onClick={() => run()}>{running ? "Running…" : "Run"}</button>
        <button className="btn" disabled={saving} onClick={() => save(false)}>{id ? "Save" : "Save report"}</button>
        {id && <button className="btn" disabled={saving} onClick={() => save(true)}>Save as new</button>}
        <button className="btn" onClick={downloadCsv}>Download CSV</button>
        <button className="btn" onClick={() => window.print()}>Print</button>
        {id && <button className="btn btn-danger" disabled={saving} onClick={remove}>Delete</button>}
      </div>
      {initial.from && !id && <p className="text-[12px] text-muted print:hidden">Started from the ready-made report &ldquo;{initial.from}&rdquo;. Change anything, then Save to keep your version.</p>}
      {error && <div className="rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-[13px] text-danger">{error}</div>}
      {notice && !error && (
        <div className="rounded-md border border-accent/30 bg-accent-soft px-3 py-2 text-[13px] text-accent print:hidden">
          {notice} <button className="ml-2 underline" onClick={() => setNotice(null)}>dismiss</button>
        </div>
      )}

      <label className="flex flex-wrap items-center gap-2 text-[13px] print:hidden">
        <span className="font-medium">Report on</span>
        <select className="input w-56 py-1" value={spec.source} onChange={(e) => changeSource(e.target.value as SourceKey)} aria-label="Report on">
          {allowed.map((k) => <option key={k} value={k}>{SOURCES[k].label}</option>)}
        </select>
        <span className="text-[12px] text-muted">{src.description}</span>
      </label>

      <div className="grid gap-3 print:hidden xl:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_minmax(0,0.8fr)]">
        <div className="card px-3 py-2.5">
          <h2 className="mb-2 text-[13px] font-semibold">Columns</h2>
          <ul className="flex flex-col gap-1">
            {spec.columns.map((c, i) => {
              const f = fieldOf(spec.source, c.field);
              if (!f) return null;
              const move = (d: number) => {
                const cols = [...spec.columns];
                [cols[i], cols[i + d]] = [cols[i + d], cols[i]];
                update({ columns: cols });
              };
              return (
                <li key={`${c.field}-${i}`} className="flex items-center gap-1.5 text-[12.5px]">
                  <span className="min-w-0 flex-1 truncate">{f.key === "_rows" ? "Count of rows" : f.label}</span>
                  {f.key !== "_rows" && (
                    <select
                      className="input w-32 py-0.5 text-[12px]"
                      value={c.agg ?? ""}
                      aria-label={`Show ${f.label} as`}
                      onChange={(e) => {
                        const cols = [...spec.columns];
                        cols[i] = { field: c.field, agg: (e.target.value || null) as Agg | null };
                        update({ columns: cols });
                      }}
                    >
                      <option value="">{summary ? "Group by" : "Value"}</option>
                      {AGGS_FOR[f.type].map((a) => <option key={a} value={a}>{AGGS[a]}</option>)}
                    </select>
                  )}
                  <button className="px-1 text-muted hover:text-ink disabled:opacity-30" disabled={i === 0} onClick={() => move(-1)} aria-label="Move up">↑</button>
                  <button className="px-1 text-muted hover:text-ink disabled:opacity-30" disabled={i === spec.columns.length - 1} onClick={() => move(1)} aria-label="Move down">↓</button>
                  <button
                    className="px-1 text-muted hover:text-danger disabled:opacity-30"
                    disabled={spec.columns.length === 1}
                    onClick={() => update({ columns: spec.columns.filter((_, j) => j !== i), sort: spec.sort.filter((s) => spec.columns.some((x, j) => j !== i && x.field === s.field)) })}
                    aria-label={`Remove ${f.label}`}
                  >
                    ✕
                  </button>
                </li>
              );
            })}
          </ul>
          <select
            className="input mt-2 w-full py-1 text-[12.5px]"
            value=""
            aria-label="Add a column"
            onChange={(e) => e.target.value && update({ columns: [...spec.columns, { field: e.target.value }] })}
          >
            <option value="">+ Add a column…</option>
            {src.fields.map((f) => <option key={f.key} value={f.key}>{f.key === "_rows" ? "Count of rows (groups the other columns)" : f.label}</option>)}
          </select>
          <p className="mt-2 text-[11px] text-muted">
            {summary ? "Summarized: one row per combination of the “Group by” columns." : "Set a column to Total, Count, Average… (or add Count of rows) to summarize by the other columns."}
          </p>
        </div>

        <div className="card px-3 py-2.5">
          <h2 className="mb-2 text-[13px] font-semibold">Filters</h2>
          <ul className="flex flex-col gap-1.5">
            {spec.filters.map((fl, i) => (
              <FilterRow
                key={i}
                fields={src.fields.filter((f) => f.key !== "_rows")}
                value={fl}
                onChange={(v) => update({ filters: spec.filters.map((x, j) => (j === i ? v : x)) })}
                onRemove={() => update({ filters: spec.filters.filter((_, j) => j !== i) })}
              />
            ))}
          </ul>
          {!spec.filters.length && <p className="text-[12px] text-muted">No filters: every {src.label.toLowerCase().replace(/s$/, "")} is included.</p>}
          <select
            className="input mt-2 w-full py-1 text-[12.5px]"
            value=""
            aria-label="Add a filter"
            onChange={(e) => {
              const f = fieldOf(spec.source, e.target.value);
              if (f) update({ filters: [...spec.filters, blankFilter(f)] });
            }}
          >
            <option value="">+ Add a filter…</option>
            {src.fields.filter((f) => f.key !== "_rows").map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
          </select>
        </div>

        <div className="card px-3 py-2.5">
          <h2 className="mb-2 text-[13px] font-semibold">Sort</h2>
          <ul className="flex flex-col gap-1.5">
            {spec.sort.map((s, i) => (
              <li key={i} className="flex items-center gap-1.5">
                <select
                  className="input min-w-0 flex-1 py-1 text-[12.5px]"
                  value={s.field}
                  aria-label="Sort by"
                  onChange={(e) => update({ sort: spec.sort.map((x, j) => (j === i ? { ...x, field: e.target.value } : x)) })}
                >
                  {[...new Set(spec.columns.map((c) => c.field))].map((k) => <option key={k} value={k}>{k === "_rows" ? "Count" : fieldOf(spec.source, k)?.label}</option>)}
                </select>
                <select className="input w-28 py-1 text-[12.5px]" value={s.dir} aria-label="Direction" onChange={(e) => update({ sort: spec.sort.map((x, j) => (j === i ? { ...x, dir: e.target.value as "asc" | "desc" } : x)) })}>
                  <option value="asc">A → Z, low first</option>
                  <option value="desc">Z → A, high first</option>
                </select>
                <button className="px-1 text-muted hover:text-danger" onClick={() => update({ sort: spec.sort.filter((_, j) => j !== i) })} aria-label="Remove sort">✕</button>
              </li>
            ))}
          </ul>
          {spec.sort.length < 3 && (
            <button className="mt-2 text-[12.5px] text-accent hover:underline" onClick={() => update({ sort: [...spec.sort, { field: spec.columns[0].field, dir: "asc" }] })}>
              + Sort by a column
            </button>
          )}
          {!spec.sort.length && <p className="mt-1 text-[11px] text-muted">Unsorted reports go by the first column{summary ? "s they group by" : ""}.</p>}
        </div>
      </div>

      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-line px-4 py-2.5">
          <h2 className="text-[13px] font-semibold">
            <span className="hidden print:inline">{practiceName} · </span>
            {name || `${src.label} report`}
          </h2>
          <span className="text-[12px] text-muted">
            {src.label}
            {filterText.length ? ` · ${filterText.join(" · ")}` : " · everything"} · run {formatDate(today)}
          </span>
          {result && (
            <span className="ml-auto text-[12px] text-muted">
              {result.count.toLocaleString("en-US")} {result.summary ? (result.count === 1 ? "group" : "groups") : result.count === 1 ? "row" : "rows"}
            </span>
          )}
        </div>
        {description && <p className="border-b border-line px-4 py-1.5 text-[12px] text-muted">{description}</p>}
        {stale && result && !running && (
          <div className="border-b border-line bg-warn-soft px-4 py-1.5 text-[12px] text-warn print:hidden">
            The report has changed. <button className="underline" onClick={() => run()}>Run it again</button> to update the results.
          </div>
        )}
        {result ? (
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  {result.columns.map((c) => (
                    <th key={c.key} className={isNumeric(c.type) ? "text-right" : ""}>{c.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {result.rows.map((row, i) => (
                  <tr key={i}>
                    {row.map((v, j) => (
                      <td key={j} className={`${isNumeric(result.columns[j].type) ? "text-right" : ""} ${v == null || v === "" ? "text-muted" : ""}`}>
                        {v == null || v === "" ? "—" : displayValue(result.columns[j].type, v, result.columns[j].options)}
                      </td>
                    ))}
                  </tr>
                ))}
                {!result.rows.length && (
                  <tr><td colSpan={result.columns.length} className="py-8 text-center text-muted">Nothing matches these filters.</td></tr>
                )}
                {result.rows.length > 0 && result.totals.some((t) => t != null) && (
                  <tr className="font-semibold">
                    {result.columns.map((c, j) => (
                      <td key={c.key} className={isNumeric(c.type) ? "text-right" : ""}>
                        {result.totals[j] != null ? displayValue(c.type, result.totals[j]) : j === 0 ? "Total" : ""}
                      </td>
                    ))}
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="px-4 py-8 text-center text-muted">{running ? "Running…" : "Run the report to see results."}</p>
        )}
        {result?.truncated && (
          <p className="border-t border-line px-4 py-2 text-[12px] text-muted">
            Showing the first {result.rows.length.toLocaleString("en-US")} of {result.count.toLocaleString("en-US")}; totals cover all of them. <button className="underline print:hidden" onClick={downloadCsv}>Download CSV</button> for every row.
          </p>
        )}
      </div>
    </div>
  );
}

const isNumeric = (t: string) => t === "money" || t === "number";

function blankFilter(f: FieldDef): SpecFilter {
  const op = OPS_FOR[f.type][0];
  return { field: f.key, op, value: op === "range" ? "this_month" : op === "in" ? [] : op === "yes" ? null : "" };
}

function FilterRow({ fields, value, onChange, onRemove }: { fields: FieldDef[]; value: SpecFilter; onChange: (v: SpecFilter) => void; onRemove: () => void }) {
  const f = fields.find((x) => x.key === value.field) ?? fields[0];
  const one = Array.isArray(value.value) ? (value.value[0] ?? "") : (value.value ?? "");
  const set = (patch: Partial<SpecFilter>) => onChange({ ...value, ...patch });
  const changeOp = (op: Op) => onChange({ field: f.key, op, value: op === "range" ? "this_month" : op === "in" ? (one ? [one] : []) : NO_VALUE.includes(op) ? null : Array.isArray(value.value) ? (value.value[0] ?? "") : (value.value ?? ""), value2: null });
  const numInput = (v: string, onV: (s: string) => void, label: string) =>
    f.type === "time" ? (
      <input type="time" className="input w-28 py-1" aria-label={label} value={v ? `${String(Math.floor(Number(v) / 60)).padStart(2, "0")}:${String(Number(v) % 60).padStart(2, "0")}` : ""} onChange={(e) => {
        const [h, m] = e.target.value.split(":").map(Number);
        onV(e.target.value ? String(h * 60 + m) : "");
      }} />
    ) : (
      <span className="flex items-center gap-1">
        {f.type === "money" && <span className="text-muted">$</span>}
        <input type="number" step={f.type === "money" ? "0.01" : "1"} className="input w-24 py-1" aria-label={label} value={v} onChange={(e) => onV(e.target.value)} />
      </span>
    );

  let editor: React.ReactNode = null;
  if (NO_VALUE.includes(value.op)) editor = null;
  else if (value.op === "in") {
    const list = Array.isArray(value.value) ? value.value : value.value ? [value.value] : [];
    editor = (
      <div className="flex flex-wrap gap-x-3 gap-y-0.5">
        {(f.options ?? []).map((o) => (
          <label key={o.value} className="flex items-center gap-1 text-[12px]">
            <input type="checkbox" checked={list.includes(o.value)} onChange={(e) => set({ value: e.target.checked ? [...list, o.value] : list.filter((x) => x !== o.value) })} />
            {o.label}
          </label>
        ))}
      </div>
    );
  } else if (value.op === "range") {
    editor = (
      <select className="input w-44 py-1" value={one} aria-label="Period" onChange={(e) => set({ value: e.target.value })}>
        {Object.entries(DATE_PRESETS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select>
    );
  } else if (value.op === "older_than" || value.op === "within_last" || value.op === "within_next") {
    editor = (
      <span className="flex items-center gap-1 text-[12px]">
        <input type="number" min={0} className="input w-20 py-1" aria-label="Days" value={one} onChange={(e) => set({ value: e.target.value })} /> days
      </span>
    );
  } else if (f.type === "date") {
    editor = (
      <span className="flex items-center gap-1 text-[12px]">
        <input type="date" className="input py-1" aria-label="Date" value={one} onChange={(e) => set({ value: e.target.value })} />
        {value.op === "between" && <>and <input type="date" className="input py-1" aria-label="To date" value={value.value2 ?? ""} onChange={(e) => set({ value2: e.target.value })} /></>}
      </span>
    );
  } else if (f.type === "number" || f.type === "money" || f.type === "time") {
    editor = (
      <span className="flex items-center gap-1 text-[12px]">
        {numInput(one, (v) => set({ value: v }), "Value")}
        {value.op === "between" && <>and {numInput(value.value2 ?? "", (v) => set({ value2: v }), "To value")}</>}
      </span>
    );
  } else if (f.type === "enum") {
    editor = (
      <select className="input py-1" value={one} aria-label="Value" onChange={(e) => set({ value: e.target.value })}>
        <option value="">Pick…</option>
        {(f.options ?? []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    );
  } else {
    editor = <input className="input min-w-0 flex-1 py-1" aria-label="Value" value={one} onChange={(e) => set({ value: e.target.value })} />;
  }

  return (
    <li className="flex flex-wrap items-center gap-1.5 text-[12.5px]">
      <select className="input w-44 py-1" value={f.key} aria-label="Filter on" onChange={(e) => onChange(blankFilter(fields.find((x) => x.key === e.target.value)!))}>
        {fields.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
      </select>
      <select className="input w-40 py-1" value={value.op} aria-label="Condition" onChange={(e) => changeOp(e.target.value as Op)}>
        {OPS_FOR[f.type].map((op) => <option key={op} value={op}>{OPS[op]}</option>)}
      </select>
      {editor}
      <button className="ml-auto px-1 text-muted hover:text-danger" onClick={onRemove} aria-label={`Remove filter on ${f.label}`}>✕</button>
    </li>
  );
}
