"use client";

import { useMemo, useState, useTransition } from "react";
import { addChartEntry, completeChartEntries, deleteChartEntry } from "@/app/actions";
import type { ChartRow } from "@/server/queries";
import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";
import { CHART_STATUS } from "@/lib/status";
import { isAnterior, normalizeSurfaces, quadrantOf, surfacesForTooth } from "@/lib/teeth";
import { Odontogram } from "./odontogram";

export type Code = {
  id: number;
  code: string;
  description: string;
  abbr: string;
  category: string;
  treatmentArea: string;
  feeCents: number;
};

type Status = "planned" | "completed" | "existing" | "condition";

// Auto-codes: composites re-pick the right code from surface count + tooth position.
const AUTO = {
  anterior: ["D2330", "D2331"],
  posterior: ["D2391", "D2392", "D2393"],
};

function autoCode(codes: Code[], current: Code | null, tooth: string | null, surfaces: string): Code | null {
  if (!current || !tooth || !surfaces) return current;
  const all = [...AUTO.anterior, ...AUTO.posterior];
  if (!all.includes(current.code)) return current;
  const family = isAnterior(tooth) ? AUTO.anterior : AUTO.posterior;
  const want = family[Math.min(surfaces.length, family.length) - 1];
  return codes.find((c) => c.code === want) ?? current;
}

const QUICK: Record<Status, string[]> = {
  planned: ["D2391", "D2392", "D2393", "D2740", "D2950", "D3330", "D7140", "D4341"],
  completed: ["D0120", "D0150", "D0274", "D0210", "D1110", "D1206", "D2391", "D2740"],
  existing: ["D2740", "D2391", "D3330", "D6010"],
  condition: ["X-CARIES", "X-MISSING", "X-FRACT", "X-WATCH", "X-IMPACT"],
};

export function ChartTab(props: {
  patientId: number;
  entries: ChartRow[];
  codes: Code[];
  providers: { id: number; abbr: string; name: string }[];
  defaultProviderId: number | null;
  showPrimary: boolean;
  canEdit: boolean;
  openPlans: { id: number; name: string }[];
}) {
  const { patientId, entries, codes, providers, defaultProviderId, canEdit, openPlans } = props;
  const [primary, setPrimary] = useState(props.showPrimary);
  const [tooth, setTooth] = useState<string | null>(null);
  const [surfaces, setSurfaces] = useState("");
  const [status, setStatus] = useState<Status>("planned");
  const [code, setCode] = useState<Code | null>(null);
  const [query, setQuery] = useState("");
  const [providerId, setProviderId] = useState<number | "">(defaultProviderId ?? "");
  const [note, setNote] = useState("");
  const [planChoice, setPlanChoice] = useState<string>(openPlans[0] ? String(openPlans[0].id) : "new");
  const [filter, setFilter] = useState<"all" | Status>("all");
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const pool = useMemo(
    () => codes.filter((c) => (status === "condition" ? c.category === "condition" : c.category !== "condition")),
    [codes, status],
  );
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return pool.filter((c) => c.code.toLowerCase().includes(q) || c.description.toLowerCase().includes(q) || c.abbr.toLowerCase().includes(q)).slice(0, 8);
  }, [pool, query]);

  const effective = autoCode(codes, code, tooth, surfaces);

  function selectTooth(t: string) {
    if (t !== tooth) setSurfaces("");
    setTooth(t === tooth ? null : t);
  }
  function toggleSurface(t: string, letter: string) {
    if (t !== tooth) {
      setTooth(t);
      setSurfaces(letter);
      return;
    }
    const has = surfaces.includes(letter);
    setSurfaces(normalizeSurfaces(has ? surfaces.replace(letter, "") : surfaces + letter));
  }

  function pickStatus(st: Status) {
    setStatus(st);
    if (code && (st === "condition") !== (code.category === "condition")) setCode(null);
  }

  const needs = effective?.treatmentArea;
  const ready =
    !!effective &&
    (needs === "mouth" ||
      ((needs === "tooth" || needs === "quadrant" || needs === "arch") && !!tooth) ||
      (needs === "surface" && !!tooth && !!surfaces));

  function add() {
    if (!effective) return;
    start(async () => {
      const r = await addChartEntry({
        patientId,
        procedureCodeId: effective.id,
        status,
        tooth,
        surfaces,
        area: needs === "quadrant" && tooth ? quadrantOf(tooth) : null,
        providerId: providerId === "" ? null : providerId,
        // "latest" = the newest open plan, resolved on the server (used right after starting a new one)
        treatmentPlanId: status !== "planned" || planChoice === "latest" ? undefined : planChoice === "new" ? "new" : Number(planChoice),
        note,
      });
      if (!r.ok) return setError(r.error);
      setError(null);
      setSurfaces("");
      setNote("");
      if (planChoice === "new") setPlanChoice("latest");
    });
  }

  const shown = entries.filter((e) => filter === "all" || e.status === filter);
  const planned = entries.filter((e) => e.status === "planned");
  const plannedTotal = planned.reduce((a, e) => a + e.feeCents, 0);
  const checkedTotal = planned.filter((e) => checked.has(e.id)).reduce((a, e) => a + e.feeCents, 0);

  function completeChecked() {
    const ids = [...checked];
    start(async () => {
      const r = await completeChartEntries(ids);
      if (!r.ok) return setError(r.error);
      setChecked(new Set());
      setError(null);
    });
  }

  function remove(id: number) {
    if (!confirm("Remove this chart entry?")) return;
    start(async () => {
      const r = await deleteChartEntry(id);
      setError(r.ok ? null : r.error);
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <div className={`grid grid-cols-1 gap-4 ${canEdit ? "xl:grid-cols-[1fr_320px]" : ""}`}>
        {/* chart */}
        <div className="card p-4">
          <div className="mb-2 flex items-center justify-between">
            <div className="flex gap-3 text-[11px]">
              {Object.entries(CHART_STATUS).map(([k, v]) => (
                <span key={k} className="flex items-center gap-1 text-muted">
                  <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: v.color }} />
                  {v.label}
                </span>
              ))}
            </div>
            <label className="flex items-center gap-1.5 text-xs text-muted">
              <input type="checkbox" checked={primary} onChange={(e) => { setPrimary(e.target.checked); setTooth(null); setSurfaces(""); }} />
              Primary teeth
            </label>
          </div>
          <Odontogram entries={entries} primary={primary} selectedTooth={tooth} selectedSurfaces={surfaces} onSelectTooth={selectTooth} onToggleSurface={toggleSurface} />
          {canEdit && <p className="mt-1 text-[11px] text-muted">Click a tooth number to select the tooth; click its surfaces to select them.</p>}
        </div>

        {/* entry */}
        {canEdit && (
        <div className="card flex flex-col gap-3 p-4">
          <div className="grid grid-cols-4 gap-1 rounded-md bg-bg p-1">
            {(["planned", "completed", "existing", "condition"] as Status[]).map((st) => (
              <button
                key={st}
                onClick={() => pickStatus(st)}
                className={`rounded px-1 py-1 text-[11px] font-medium ${status === st ? "bg-panel shadow-sm" : "text-muted"}`}
                style={status === st ? { color: CHART_STATUS[st].color } : undefined}
              >
                {st === "planned" ? "Tx plan" : CHART_STATUS[st].label}
              </button>
            ))}
          </div>

          <div>
            <div className="label">Tooth / surfaces</div>
            {tooth ? (
              <div className="flex items-center gap-2">
                <span className="font-mono text-[15px] font-semibold">#{tooth}</span>
                <div className="flex gap-1">
                  {surfacesForTooth(tooth).map((l) => (
                    <button
                      key={l}
                      onClick={() => toggleSurface(tooth, l)}
                      className={`h-7 w-7 rounded border font-mono text-xs font-semibold ${surfaces.includes(l) ? "border-accent bg-accent text-white" : "border-line"}`}
                    >
                      {l}
                    </button>
                  ))}
                </div>
                <button className="ml-auto text-xs text-muted underline" onClick={() => { setTooth(null); setSurfaces(""); }}>clear</button>
              </div>
            ) : (
              <p className="text-[13px] text-muted">None — whole-mouth procedure</p>
            )}
          </div>

          <div>
            <div className="label">Procedure</div>
            {effective ? (
              <div className="flex items-start justify-between gap-2 rounded-md border border-line px-2.5 py-1.5">
                <div>
                  <div className="font-mono text-xs font-semibold">{effective.code}</div>
                  <div className="text-[13px]">{effective.description}</div>
                  {effective.id !== code?.id && <div className="text-[11px] text-accent">Auto-coded from {surfaces.length} surface{surfaces.length === 1 ? "" : "s"}</div>}
                </div>
                <div className="text-right">
                  {status !== "condition" && status !== "existing" && <div className="text-[13px] font-medium">{money(effective.feeCents)}</div>}
                  <button className="text-xs text-muted underline" onClick={() => setCode(null)}>change</button>
                </div>
              </div>
            ) : (
              <>
                <input className="input" placeholder="Search code or description" value={query} onChange={(e) => setQuery(e.target.value)} />
                {matches.length > 0 && (
                  <ul className="mt-1 max-h-48 overflow-auto rounded-md border border-line">
                    {matches.map((c) => (
                      <li key={c.id}>
                        <button className="flex w-full justify-between gap-2 px-2.5 py-1.5 text-left text-[13px] hover:bg-accent-soft" onClick={() => { setCode(c); setQuery(""); }}>
                          <span><span className="font-mono text-xs font-semibold">{c.code}</span> {c.description}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="mt-2 flex flex-wrap gap-1">
                  {QUICK[status].map((k) => {
                    const c = codes.find((x) => x.code === k);
                    return c ? (
                      <button key={k} className="btn btn-sm" title={c.description} onClick={() => setCode(c)}>{c.abbr}</button>
                    ) : null;
                  })}
                </div>
              </>
            )}
          </div>

          {status !== "condition" && (
            <div>
              <label className="label" htmlFor="prov">Provider</label>
              <select id="prov" className="input" value={providerId} onChange={(e) => setProviderId(e.target.value ? Number(e.target.value) : "")}>
                <option value="">Patient&apos;s primary provider</option>
                {providers.map((p) => <option key={p.id} value={p.id}>{p.abbr} · {p.name}</option>)}
              </select>
            </div>
          )}
          {status === "planned" && (
            <div>
              <label className="label" htmlFor="plan">Add to treatment plan</label>
              <select id="plan" className="input" value={planChoice === "latest" ? String(openPlans[0]?.id ?? "new") : planChoice} onChange={(e) => setPlanChoice(e.target.value)}>
                {openPlans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                <option value="new">+ Start a new plan</option>
              </select>
            </div>
          )}
          <input className="input" placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />

          {error && <p className="text-[13px] text-danger">{error}</p>}
          <button className="btn btn-primary" disabled={!ready || pending} onClick={add}>
            {pending ? "Saving…" : status === "completed" ? "Complete & post charge" : `Add ${status === "planned" ? "to treatment plan" : CHART_STATUS[status].label.toLowerCase()}`}
          </button>
          {effective && !ready && (
            <p className="text-[11px] text-muted">
              {needs === "surface" ? "Select a tooth and at least one surface." : needs === "quadrant" ? "Select any tooth in the quadrant." : needs === "arch" ? "Select any tooth in the arch." : "Select a tooth."}
            </p>
          )}
        </div>
        )}
      </div>

      {/* progress notes */}
      <div className="card overflow-hidden">
        <div className="flex items-center gap-3 border-b border-line px-4 py-2.5">
          <div className="flex gap-1">
            {(["all", "planned", "completed", "existing", "condition"] as const).map((f) => (
              <button key={f} onClick={() => setFilter(f)} className={`rounded-md px-2.5 py-1 text-xs font-medium ${filter === f ? "bg-accent-soft text-accent" : "text-muted hover:bg-bg"}`}>
                {f === "all" ? "All" : f === "planned" ? "Treatment plan" : CHART_STATUS[f].label}
                <span className="ml-1 opacity-60">{f === "all" ? entries.length : entries.filter((e) => e.status === f).length}</span>
              </button>
            ))}
          </div>
          <div className="ml-auto flex items-center gap-3 text-xs">
            {planned.length > 0 && <span className="text-muted">Planned total <strong className="text-ink">{money(plannedTotal)}</strong></span>}
            {checked.size > 0 && canEdit && (
              <button className="btn btn-primary btn-sm" disabled={pending} onClick={completeChecked}>
                Complete {checked.size} ({money(checkedTotal)})
              </button>
            )}
          </div>
        </div>
        <table className="table">
          <thead>
            <tr>
              <th className="w-8" />
              <th>Date</th>
              <th>Tooth</th>
              <th>Surf</th>
              <th>Code</th>
              <th>Description</th>
              <th>Status</th>
              <th>Prov</th>
              <th className="text-right">Fee</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {shown.map((e) => (
              <tr key={e.id} className={tooth && e.tooth === tooth ? "bg-accent-soft/50" : ""}>
                <td>
                  {e.status === "planned" && canEdit && (
                    <input
                      type="checkbox"
                      aria-label={`Select ${e.code}`}
                      checked={checked.has(e.id)}
                      onChange={(ev) => {
                        const n = new Set(checked);
                        if (ev.target.checked) n.add(e.id);
                        else n.delete(e.id);
                        setChecked(n);
                      }}
                    />
                  )}
                </td>
                <td className="whitespace-nowrap">{formatDate(e.completedOn ?? e.createdOn)}</td>
                <td className="font-mono">{e.tooth ?? e.area ?? ""}</td>
                <td className="font-mono">{e.surfaces ?? ""}</td>
                <td className="font-mono text-xs">{e.code}</td>
                <td>{e.description}{e.note && <span className="ml-1 text-muted">— {e.note}</span>}</td>
                <td><span className={`chip ${CHART_STATUS[e.status].cls}`}>{CHART_STATUS[e.status].label}</span></td>
                <td className="text-xs">{e.providerAbbr ?? ""}</td>
                <td className="text-right tabular-nums">{e.feeCents ? money(e.feeCents) : ""}</td>
                <td className="text-right">
                  {e.status !== "completed" && canEdit && (
                    <button className="text-xs text-muted hover:text-danger" onClick={() => remove(e.id)} aria-label="Remove">✕</button>
                  )}
                </td>
              </tr>
            ))}
            {!shown.length && (
              <tr><td colSpan={10} className="py-6 text-center text-muted">Nothing charted.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
