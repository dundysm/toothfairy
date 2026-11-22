"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { createPerioExam, deletePerioExam, finalizePerioExam, savePerioExam } from "@/app/clinical-actions";
import { formatDate } from "@/lib/dates";
import { compare, entryPath, PD_MAX, REC_MAX, REC_MIN, summarize, type PerioTeeth, type PerioTooth } from "@/lib/perio";
import { furcationSitesFor, PerioGrid } from "./perio-grid";

export type ExamData = {
  id: number;
  examDate: string;
  providerId: number | null;
  provider: string | null;
  teeth: PerioTeeth;
  notes: string | null;
  stage: string | null;
  grade: string | null;
  finalizedAt: string | null;
  finalizedByName: string | null;
};

type Props = {
  patientId: number;
  exams: ExamData[]; // newest first
  providers: { id: number; abbr: string; name: string }[];
  canEdit: boolean;
  today: string;
};

export function PerioTab({ patientId, exams, providers, canEdit, today }: Props) {
  const [selectedId, setSelectedId] = useState<number | null>(exams[0]?.id ?? null);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const exam = exams.find((e) => e.id === selectedId) ?? exams[0] ?? null;

  function newExam() {
    start(async () => {
      const r = await createPerioExam(patientId);
      if (!r.ok) return setError(r.error);
      setError(null);
      setSelectedId(r.id ?? null);
    });
  }

  if (!exam) {
    return (
      <div className="card mx-auto mt-6 max-w-md p-6 text-center">
        <h2 className="text-[15px] font-semibold">No perio exams yet</h2>
        <p className="mt-1 text-[13px] text-muted">Six-point probing, bleeding, recession, mobility and furcations, compared exam to exam.</p>
        {canEdit && <button className="btn btn-primary mt-4" disabled={pending} onClick={newExam}>{pending ? "Starting…" : "Start perio exam"}</button>}
        {error && <p className="mt-2 text-[13px] text-danger">{error}</p>}
      </div>
    );
  }

  const older = exams.filter((e) => e.examDate < exam.examDate || (e.examDate === exam.examDate && e.id < exam.id));
  const hasDraft = exams.some((e) => !e.finalizedAt);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-xs text-muted" htmlFor="examPick">Exam</label>
        <select id="examPick" className="input w-auto" value={exam.id} onChange={(e) => setSelectedId(Number(e.target.value))}>
          {exams.map((e) => (
            <option key={e.id} value={e.id}>
              {formatDate(e.examDate)} {e.provider ? `· ${e.provider}` : ""} {e.finalizedAt ? "" : "(in progress)"}
            </option>
          ))}
        </select>
        {canEdit && !hasDraft && <button className="btn btn-sm" disabled={pending} onClick={newExam}>New exam</button>}
        <Link className="btn btn-sm ml-auto" href={`/patients/${patientId}/perio/${exam.id}/print`} target="_blank">Print</Link>
      </div>
      {error && <p className="text-[13px] text-danger">{error}</p>}
      <ExamEditor key={exam.id} exam={exam} older={older} providers={providers} canEdit={canEdit && !exam.finalizedAt} today={today} onDeleted={() => setSelectedId(null)} />
    </div>
  );
}

type Mode = "pd" | "rec";

function ExamEditor({ exam, older, providers, canEdit, today, onDeleted }: { exam: ExamData; older: ExamData[]; providers: Props["providers"]; canEdit: boolean; today: string; onDeleted: () => void }) {
  const [teeth, setTeeth] = useState<PerioTeeth>(exam.teeth);
  const [meta, setMeta] = useState({
    examDate: exam.examDate,
    providerId: exam.providerId,
    notes: exam.notes ?? "",
    stage: exam.stage ?? "",
    grade: exam.grade ?? "",
  });
  const [mode, setMode] = useState<Mode>("pd");
  const [cursor, setCursor] = useState(0);
  const [lastSet, setLastSet] = useState<number | null>(null);
  const [selectedTooth, setSelectedTooth] = useState<string | null>(null);
  const [compareId, setCompareId] = useState<number | null>(older[0]?.id ?? null);
  const [save, setSave] = useState<{ state: "idle" | "saving" | "saved" | "error"; error?: string }>({ state: "idle" });
  const [pending, start] = useTransition();
  const gridRef = useRef<HTMLDivElement>(null);
  const pendingKey = useRef<{ key: string; at: number; index: number } | null>(null);
  const dirty = useRef(false);

  const path = useMemo(() => entryPath(teeth), [teeth]);
  const pos = Math.min(cursor, Math.max(0, path.length - 1));
  const cell = path[pos] ?? null;
  const summary = useMemo(() => summarize(teeth), [teeth]);
  const cmpExam = older.find((e) => e.id === compareId) ?? null;
  const cmp = useMemo(() => (cmpExam ? compare(cmpExam.teeth, teeth) : null), [cmpExam, teeth]);

  // autosave, debounced
  useEffect(() => {
    if (!canEdit || !dirty.current) return;
    setSave({ state: "saving" });
    const t = setTimeout(async () => {
      const r = await savePerioExam(exam.id, teeth, { ...meta, providerId: meta.providerId });
      setSave(r.ok ? { state: "saved" } : { state: "error", error: r.error });
    }, 700);
    return () => clearTimeout(t);
  }, [teeth, meta, canEdit, exam.id]);

  const update = useCallback((tooth: string, f: (t: PerioTooth) => PerioTooth) => {
    dirty.current = true;
    setTeeth((cur) => ({ ...cur, [tooth]: f(structuredClone(cur[tooth])) }));
  }, []);
  const setMetaField = <K extends keyof typeof meta>(k: K, v: (typeof meta)[K]) => {
    dirty.current = true;
    setMeta((m) => ({ ...m, [k]: v }));
  };

  function setValue(index: number, value: number | null) {
    const c = path[index];
    if (!c) return;
    update(c.tooth, (t) => {
      t[mode][c.site] = value;
      return t;
    });
  }

  function toggleFlag(flag: "bop" | "sup" | "plaque") {
    const c = path[lastSet ?? pos];
    if (!c) return;
    update(c.tooth, (t) => {
      t[flag][c.site] = !t[flag][c.site];
      return t;
    });
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (!canEdit || !cell) return;
    const k = e.key;
    const now = Date.now();
    const pk = pendingKey.current;
    if (/^[0-9]$/.test(k)) {
      e.preventDefault();
      const d = Number(k);
      // "1" then a digit quickly = 10-15 on the cell just entered
      if (pk && pk.key === "1" && now - pk.at < 800 && mode === "pd" && 10 + d <= PD_MAX) {
        setValue(pk.index, 10 + d);
        pendingKey.current = null;
        return;
      }
      const negative = pk && pk.key === "-" && now - pk.at < 1500 && mode === "rec";
      const v = negative ? -d : d;
      if (mode === "rec" && (v < REC_MIN || v > REC_MAX)) return;
      setValue(pos, v);
      setLastSet(pos);
      pendingKey.current = { key: k, at: now, index: pos };
      setCursor(Math.min(pos + 1, path.length - 1));
      return;
    }
    if (k === "-" && mode === "rec") {
      e.preventDefault();
      pendingKey.current = { key: "-", at: now, index: pos };
      return;
    }
    const lower = k.toLowerCase();
    if (lower === "b" || lower === "s" || lower === "p") {
      e.preventDefault();
      toggleFlag(lower === "b" ? "bop" : lower === "s" ? "sup" : "plaque");
      return;
    }
    if (k === " " || k === "ArrowRight") {
      e.preventDefault();
      setLastSet(null);
      setCursor(Math.min(pos + 1, path.length - 1));
    } else if (k === "ArrowLeft") {
      e.preventDefault();
      setLastSet(null);
      setCursor(Math.max(pos - 1, 0));
    } else if (k === "Backspace" || k === "Delete") {
      e.preventDefault();
      const target = k === "Backspace" && pos > 0 && path[pos] && teeth[path[pos].tooth][mode][path[pos].site] == null ? pos - 1 : pos;
      setValue(target, null);
      setCursor(target);
      setLastSet(null);
    }
  }

  function onCell(tooth: string, site: number, field: Mode) {
    const i = path.findIndex((c) => c.tooth === tooth && c.site === site);
    if (i < 0) return;
    setMode(field);
    setCursor(i);
    setLastSet(null);
    gridRef.current?.focus();
  }

  function finalize() {
    if (!confirm("Finalize this exam? It becomes read-only and part of the record.")) return;
    start(async () => {
      const r = await savePerioExam(exam.id, teeth, meta);
      if (!r.ok) return setSave({ state: "error", error: r.error });
      const f = await finalizePerioExam(exam.id);
      if (!f.ok) setSave({ state: "error", error: f.error });
    });
  }

  function remove() {
    if (!confirm("Delete this unfinished exam?")) return;
    start(async () => {
      const r = await deletePerioExam(exam.id);
      if (!r.ok) return setSave({ state: "error", error: r.error });
      onDeleted();
    });
  }

  const tooth = selectedTooth ? teeth[selectedTooth] : null;

  return (
    <div className="grid grid-cols-1 gap-3 2xl:grid-cols-[1fr_260px]">
      <div className="card flex flex-col gap-2 p-3">
        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          {canEdit ? (
            <>
              <div className="grid grid-cols-2 gap-1 rounded-md bg-bg p-1">
                {(["pd", "rec"] as const).map((m) => (
                  <button key={m} onClick={() => { setMode(m); gridRef.current?.focus(); }} className={`rounded px-2 py-1 text-xs font-medium ${mode === m ? "bg-panel shadow-sm" : "text-muted"}`}>
                    {m === "pd" ? "Probing depths" : "Recession"}
                  </button>
                ))}
              </div>
              <span className="text-muted">
                {cell ? <>At <b className="text-ink">#{cell.tooth} {["DF", "F", "MF", "DL", "L", "ML"][cell.site]}</b> · </> : null}
                type 0–9 (1 then 0–5 for 10–15{mode === "rec" ? ", − first for overgrowth" : ""}) · <kbd>B</kbd> bleeding · <kbd>S</kbd> suppuration · <kbd>P</kbd> plaque · space skips · ⌫ clears
              </span>
              <span className={`ml-auto ${save.state === "error" ? "text-danger" : "text-muted"}`}>
                {save.state === "saving" ? "Saving…" : save.state === "saved" ? "Saved" : save.state === "error" ? save.error : ""}
              </span>
            </>
          ) : (
            <span className="text-muted">
              {exam.finalizedAt ? `Finalized${exam.finalizedByName ? ` by ${exam.finalizedByName}` : ""} — read-only.` : "View only."}
            </span>
          )}
        </div>
        <div
          ref={gridRef}
          tabIndex={canEdit ? 0 : -1}
          onKeyDown={onKeyDown}
          className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          aria-label="Perio chart — type measurements"
        >
          <PerioGrid
            teeth={teeth}
            delta={cmp?.delta}
            cursor={canEdit ? cell : null}
            mode={mode}
            selectedTooth={selectedTooth}
            onCell={canEdit ? onCell : undefined}
            onTooth={(t) => setSelectedTooth(t === selectedTooth ? null : t)}
          />
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted">
          <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-danger" />bleeding</span>
          <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-warn" />suppuration</span>
          <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-sky-500" />plaque</span>
          <span><span className="mr-1 inline-block h-0.5 w-3 bg-[#2563eb] align-middle" />gingival margin</span>
          <span><span className="mr-1 inline-block h-0.5 w-3 bg-danger align-middle" />attachment level</span>
          <span>furcation △ I ▲ II ◆ III</span>
          {cmp && <span>small numbers = change of 2+ mm since {formatDate(cmpExam!.examDate)}</span>}
        </div>
      </div>

      <div className="flex flex-col gap-3">
        {tooth && selectedTooth && (
          <ToothPanel tooth={selectedTooth} data={tooth} canEdit={canEdit} onChange={(f) => update(selectedTooth, f)} onClose={() => setSelectedTooth(null)} />
        )}

        <section className="card p-3 text-[12px]">
          <h3 className="mb-1.5 text-[13px] font-semibold">Summary</h3>
          <dl className="grid grid-cols-[1fr_auto] gap-y-0.5">
            <dt className="text-muted">Teeth present</dt><dd>{summary.teethPresent}</dd>
            <dt className="text-muted">Sites probed</dt><dd>{summary.sitesProbed} / {summary.teethPresent * 6}</dd>
            <dt className="text-muted">Mean depth</dt><dd>{summary.meanPd ?? "—"}{summary.meanPd != null ? " mm" : ""}</dd>
            <dt className="text-muted">Sites 4–5 mm</dt><dd className={summary.sites4to5 ? "text-warn" : ""}>{summary.sites4to5}</dd>
            <dt className="text-muted">Sites ≥ 6 mm</dt><dd className={summary.sites6plus ? "font-semibold text-danger" : ""}>{summary.sites6plus}</dd>
            <dt className="text-muted">Bleeding</dt><dd>{summary.bopPercent ?? "—"}{summary.bopPercent != null ? "%" : ""}</dd>
            <dt className="text-muted">Plaque</dt><dd>{summary.plaquePercent ?? "—"}{summary.plaquePercent != null ? "%" : ""}</dd>
            <dt className="text-muted">Max attachment loss</dt><dd>{summary.maxCal ?? "—"}{summary.maxCal != null ? " mm" : ""}</dd>
            <dt className="text-muted">Mobile teeth</dt><dd>{summary.mobileTeeth}</dd>
            <dt className="text-muted">Furcations</dt><dd>{summary.furcations}</dd>
          </dl>
          {older.length > 0 && (
            <div className="mt-2 border-t border-line pt-2">
              <label className="label" htmlFor="cmp">Compare with</label>
              <select id="cmp" className="input" value={compareId ?? ""} onChange={(e) => setCompareId(e.target.value ? Number(e.target.value) : null)}>
                <option value="">No comparison</option>
                {older.map((o) => <option key={o.id} value={o.id}>{formatDate(o.examDate)}</option>)}
              </select>
              {cmp && (
                <p className="mt-1">
                  <span className={cmp.worse ? "font-semibold text-danger" : ""}>{cmp.worse} site{cmp.worse === 1 ? "" : "s"} deeper by 2+ mm</span>
                  {" · "}
                  <span className={cmp.better ? "text-accent" : ""}>{cmp.better} improved by 2+ mm</span>
                </p>
              )}
            </div>
          )}
        </section>

        <section className="card flex flex-col gap-2 p-3 text-[12px]">
          <h3 className="text-[13px] font-semibold">Exam</h3>
          <fieldset disabled={!canEdit} className="flex flex-col gap-2">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="label" htmlFor="examDate">Date</label>
                <input id="examDate" type="date" className="input" max={today} value={meta.examDate} onChange={(e) => setMetaField("examDate", e.target.value)} />
              </div>
              <div>
                <label className="label" htmlFor="examProv">Provider</label>
                <select id="examProv" className="input" value={meta.providerId ?? ""} onChange={(e) => setMetaField("providerId", e.target.value ? Number(e.target.value) : null)}>
                  <option value="">—</option>
                  {providers.map((p) => <option key={p.id} value={p.id}>{p.abbr}</option>)}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="label" htmlFor="stage">Diagnosis</label>
                <select id="stage" className="input" value={meta.stage} onChange={(e) => setMetaField("stage", e.target.value)}>
                  <option value="">—</option>
                  {["Health", "Gingivitis", "Stage I", "Stage II", "Stage III", "Stage IV"].map((v) => <option key={v}>{v}</option>)}
                </select>
              </div>
              <div>
                <label className="label" htmlFor="grade">Grade</label>
                <select id="grade" className="input" value={meta.grade} onChange={(e) => setMetaField("grade", e.target.value)}>
                  <option value="">—</option>
                  {["Grade A", "Grade B", "Grade C"].map((v) => <option key={v}>{v}</option>)}
                </select>
              </div>
            </div>
            <div>
              <label className="label" htmlFor="perioNotes">Notes</label>
              <textarea id="perioNotes" className="input min-h-16" value={meta.notes} onChange={(e) => setMetaField("notes", e.target.value)} />
            </div>
          </fieldset>
          <p className="text-[11px] text-muted">Diagnosis is the clinician&apos;s call (2017 AAP/EFP staging and grading); Toothfairy doesn&apos;t compute it.</p>
          {canEdit && (
            <div className="flex gap-2">
              <button className="btn btn-primary btn-sm" disabled={pending} onClick={finalize}>Finalize exam</button>
              <button className="btn btn-sm text-danger" disabled={pending} onClick={remove}>Delete</button>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function ToothPanel({ tooth, data, canEdit, onChange, onClose }: { tooth: string; data: PerioTooth; canEdit: boolean; onChange: (f: (t: PerioTooth) => PerioTooth) => void; onClose: () => void }) {
  const furc = furcationSitesFor(tooth);
  return (
    <section className="card p-3 text-[12px]">
      <div className="mb-2 flex items-center">
        <h3 className="text-[13px] font-semibold">Tooth #{tooth}</h3>
        <button className="ml-auto text-xs text-muted" onClick={onClose} aria-label="Close tooth panel">✕</button>
      </div>
      <fieldset disabled={!canEdit} className="flex flex-col gap-2">
        <div className="flex gap-3">
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={!!data.missing} onChange={(e) => onChange((t) => ({ ...t, missing: e.target.checked || undefined }))} /> Missing
          </label>
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={!!data.implant} onChange={(e) => onChange((t) => ({ ...t, implant: e.target.checked || undefined }))} /> Implant
          </label>
        </div>
        {!data.missing && (
          <>
            <div>
              <div className="label">Mobility</div>
              <div className="flex gap-1">
                {[0, 1, 2, 3].map((m) => (
                  <button key={m} type="button" className={`btn btn-sm ${(data.mobility ?? 0) === m ? "btn-primary" : ""}`} onClick={() => onChange((t) => ({ ...t, mobility: m || null }))}>
                    {m === 0 ? "None" : ["I", "II", "III"][m - 1]}
                  </button>
                ))}
              </div>
            </div>
            {furc.length > 0 && (
              <div>
                <div className="label">Furcation</div>
                <div className="grid grid-cols-2 gap-1.5">
                  {furc.map((k) => (
                    <label key={k} className="flex items-center gap-1.5">
                      <span className="w-14 text-muted">{{ f: "Facial", l: "Lingual", m: "Mesial", d: "Distal" }[k]}</span>
                      <select
                        className="input py-0.5"
                        value={data.furcation?.[k] ?? 0}
                        onChange={(e) => onChange((t) => ({ ...t, furcation: { ...t.furcation, [k]: Number(e.target.value) || undefined } }))}
                      >
                        <option value={0}>—</option>
                        <option value={1}>I</option>
                        <option value={2}>II</option>
                        <option value={3}>III</option>
                      </select>
                    </label>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </fieldset>
    </section>
  );
}
