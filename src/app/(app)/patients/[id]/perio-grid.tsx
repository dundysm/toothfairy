"use client";

import { Fragment } from "react";
import { LOWER, UPPER, screenSites, type PerioTeeth, type Side } from "@/lib/perio";

/*
 * The perio chart grid. Pure rendering — used by the editor and the print page.
 * Upper arch: facial rows above the tooth numbers, lingual below.
 * Lower arch: lingual above, facial below. Graphs draw apical away from the numbers.
 */

export type GridProps = {
  teeth: PerioTeeth;
  delta?: Record<string, (number | null)[]> | null;
  cursor?: { tooth: string; site: number } | null;
  mode?: "pd" | "rec";
  selectedTooth?: string | null;
  onCell?: (tooth: string, site: number, field: "pd" | "rec") => void;
  onTooth?: (tooth: string) => void;
};

const FURCATION_TEETH: Record<string, ("f" | "l" | "m" | "d")[]> = {
  "1": ["f", "m", "d"], "2": ["f", "m", "d"], "3": ["f", "m", "d"],
  "14": ["f", "m", "d"], "15": ["f", "m", "d"], "16": ["f", "m", "d"],
  "5": ["m", "d"], "12": ["m", "d"],
  "17": ["f", "l"], "18": ["f", "l"], "19": ["f", "l"],
  "30": ["f", "l"], "31": ["f", "l"], "32": ["f", "l"],
};
export const furcationSitesFor = (tooth: string) => FURCATION_TEETH[tooth] ?? [];

function pdClass(v: number | null | undefined) {
  if (v == null) return "text-muted";
  if (v >= 5) return "font-bold text-danger";
  if (v === 4) return "font-semibold text-warn";
  return "";
}

export function PerioGrid({ teeth, delta, cursor, mode = "pd", selectedTooth, onCell, onTooth }: GridProps) {
  return (
    <div className="flex flex-col gap-3">
      <Arch list={UPPER} rows={["mobility", "furc-f", "rec-f", "pd-f", "graph-f", "num", "graph-l", "pd-l", "rec-l", "furc-l"]} {...{ teeth, delta, cursor, mode, selectedTooth, onCell, onTooth }} />
      <Arch list={LOWER} rows={["furc-l", "rec-l", "pd-l", "graph-l", "num", "graph-f", "pd-f", "rec-f", "furc-f", "mobility"]} {...{ teeth, delta, cursor, mode, selectedTooth, onCell, onTooth }} />
    </div>
  );
}

type Row = "mobility" | "furc-f" | "furc-l" | "rec-f" | "rec-l" | "pd-f" | "pd-l" | "graph-f" | "graph-l" | "num";

const LABEL: Record<Row, string> = {
  mobility: "Mobility",
  "furc-f": "Furcation",
  "furc-l": "Furcation",
  "rec-f": "Recession",
  "rec-l": "Recession",
  "pd-f": "Probing",
  "pd-l": "Probing",
  "graph-f": "Facial",
  "graph-l": "Lingual",
  num: "",
};

function Arch({ list, rows, teeth, delta, cursor, mode, selectedTooth, onCell, onTooth }: GridProps & { list: string[]; rows: Row[] }) {
  const numIdx = rows.indexOf("num");
  return (
    <table className="w-full table-fixed border-collapse text-center text-[11px] tabular-nums select-none">
      <colgroup>
        <col className="w-[70px]" />
        {list.flatMap((t) => [0, 1, 2].map((k) => <col key={`${t}-${k}`} />))}
      </colgroup>
      <tbody>
        {rows.map((row, ri) => {
          const side: Side = row.endsWith("-l") ? "l" : "f";
          if (row === "graph-f" || row === "graph-l") {
            // apical (roots) points away from the tooth-number row
            const apicalUp = ri < numIdx;
            return (
              <tr key={row}>
                <td className="pr-1 text-right text-[10px] text-muted">{LABEL[row]}</td>
                <td colSpan={48} className="p-0">
                  <Graph list={list} teeth={teeth} side={side} apicalUp={apicalUp} />
                </td>
              </tr>
            );
          }
          return (
            <tr key={row} className={row === "num" ? "border-y border-line" : ""}>
              <td className="pr-1 text-right text-[10px] whitespace-nowrap text-muted">{LABEL[row]}</td>
              {list.map((tooth) => {
                const x = teeth[tooth];
                const missing = !!x?.missing;
                const dim = missing ? "bg-bg/80" : "";
                if (row === "num") {
                  return (
                    <td key={tooth} colSpan={3} className="p-0">
                      <button
                        type="button"
                        onClick={onTooth ? () => onTooth(tooth) : undefined}
                        disabled={!onTooth}
                        className={`w-full py-1 text-[12px] font-semibold ${selectedTooth === tooth ? "bg-accent-soft text-accent" : ""} ${missing ? "text-muted line-through" : ""}`}
                        title={missing ? `#${tooth} missing` : `Tooth #${tooth}`}
                      >
                        {tooth}
                        {x?.implant && <span className="ml-0.5 text-[9px] font-normal text-accent">imp</span>}
                      </button>
                    </td>
                  );
                }
                if (row === "mobility") {
                  return (
                    <td key={tooth} colSpan={3} className={`h-5 ${dim} ${(x?.mobility ?? 0) >= 2 ? "font-bold text-danger" : ""}`}>
                      {!missing && x?.mobility ? x.mobility : ""}
                    </td>
                  );
                }
                if (row === "furc-f" || row === "furc-l") {
                  // facial furcations on the facial row; lingual, mesial and distal (probed from the palate) on the lingual row
                  const sites = furcationSitesFor(tooth);
                  const shown = side === "f" ? sites.filter((k) => k === "f") : sites.filter((k) => k !== "f");
                  const text = missing ? "" : shown.map((k) => (x?.furcation?.[k] ? `${shown.length > 1 ? k.toUpperCase() : ""}${"△▲◆"[x.furcation[k]! - 1] ?? ""}` : "")).join(" ");
                  return <td key={tooth} colSpan={3} className={`h-5 text-danger ${dim}`}>{text}</td>;
                }
                const field = row.startsWith("pd") ? "pd" : "rec";
                return (
                  <Fragment key={tooth}>
                    {screenSites(tooth, side).map((site, k) => {
                      const v = x?.[field][site];
                      const active = !!cursor && cursor.tooth === tooth && cursor.site === site && mode === field;
                      const raw = field === "pd" ? delta?.[tooth]?.[site] : null;
                      const d = raw != null && Math.abs(raw) >= 2 ? raw : null; // 2 mm+ is a real change; smaller is probing noise
                      return (
                        <td
                          key={site}
                          className={`relative h-6 p-0 ${k === 0 ? "border-l border-line" : ""} ${dim}`}
                        >
                          {!missing && (
                            <button
                              type="button"
                              disabled={!onCell}
                              onClick={onCell ? () => onCell(tooth, site, field) : undefined}
                              className={`relative h-full w-full ${active ? "rounded-sm bg-accent text-white" : field === "pd" ? pdClass(v) : v != null && v < 0 ? "text-accent" : ""}`}
                              aria-label={`#${tooth} ${["DF", "F", "MF", "DL", "L", "ML"][site]} ${field === "pd" ? "probing depth" : "recession"}`}
                            >
                              {field === "pd" && (x.bop[site] || x.sup[site] || x.plaque[site]) && (
                                <span className="absolute top-0 left-1/2 flex -translate-x-1/2 gap-px">
                                  {x.bop[site] && <span className="h-1.5 w-1.5 rounded-full bg-danger" title="Bleeding" />}
                                  {x.sup[site] && <span className="h-1.5 w-1.5 rounded-full bg-warn" title="Suppuration" />}
                                  {x.plaque[site] && <span className="h-1.5 w-1.5 rounded-full bg-sky-500" title="Plaque" />}
                                </span>
                              )}
                              <span className={`${field === "pd" ? "relative top-0.5" : ""} ${d != null ? "pr-2" : ""}`}>{v ?? (active ? "_" : "")}</span>
                              {d != null && (
                                <span className={`absolute right-0 bottom-0 text-[8px] leading-none ${active ? "text-white" : d > 0 ? "text-danger" : "text-accent"}`}>
                                  {d > 0 ? `+${d}` : d}
                                </span>
                              )}
                            </button>
                          )}
                        </td>
                      );
                    })}
                  </Fragment>
                );
              })}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** Gingival margin (blue) and attachment level (red) per site; the pocket is shaded between them. */
function Graph({ list, teeth, side, apicalUp }: { list: string[]; teeth: PerioTeeth; side: Side; apicalUp: boolean }) {
  const H = 46; // viewBox height
  const CEJ = 10; // CEJ line, measured from the crown edge
  const MM = 2.4; // units per mm
  const y = (mm: number) => {
    const fromCrown = Math.max(0, Math.min(H, CEJ + mm * MM));
    return apicalUp ? H - fromCrown : fromCrown;
  };
  type P = { x: number; gm: number; al: number };
  const runs: P[][] = [];
  let run: P[] = [];
  list.forEach((tooth, c) => {
    const t = teeth[tooth];
    screenSites(tooth, side).forEach((site, k) => {
      const pd = t?.pd[site];
      if (!t || t.missing || pd == null) {
        if (run.length) runs.push(run);
        run = [];
        return;
      }
      const rec = t.rec[site] ?? 0;
      run.push({ x: c * 3 + k + 0.5, gm: rec, al: rec + pd });
    });
  });
  if (run.length) runs.push(run);
  const pts = (r: P[], f: (p: P) => number) => r.map((p) => `${p.x},${y(f(p))}`).join(" ");

  return (
    <svg viewBox={`0 0 48 ${H}`} preserveAspectRatio="none" className="block h-14 w-full" aria-hidden>
      {list.map((tooth, c) => (
        <Fragment key={tooth}>
          <line x1={c * 3} x2={c * 3} y1={0} y2={H} stroke="var(--color-line)" vectorEffect="non-scaling-stroke" strokeWidth={0.5} />
          {teeth[tooth]?.missing && <rect x={c * 3} y={0} width={3} height={H} fill="var(--color-bg)" />}
        </Fragment>
      ))}
      {[3, 6, 9].map((mm) => (
        <line key={mm} x1={0} x2={48} y1={y(mm)} y2={y(mm)} stroke="var(--color-line)" strokeDasharray="2 3" vectorEffect="non-scaling-stroke" strokeWidth={0.5} />
      ))}
      <line x1={0} x2={48} y1={y(0)} y2={y(0)} stroke="var(--color-muted)" vectorEffect="non-scaling-stroke" strokeWidth={0.75} />
      {runs.map((r, i) => (
        <Fragment key={i}>
          <polygon points={`${pts(r, (p) => p.gm)} ${pts([...r].reverse(), (p) => p.al)}`} fill="var(--color-danger)" fillOpacity={0.12} />
          <polyline points={pts(r, (p) => p.gm)} fill="none" stroke="#2563eb" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
          <polyline points={pts(r, (p) => p.al)} fill="none" stroke="var(--color-danger)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
        </Fragment>
      ))}
    </svg>
  );
}
