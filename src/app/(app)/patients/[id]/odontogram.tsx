"use client";

import type { ChartRow } from "@/server/queries";
import { CHART_STATUS } from "@/lib/status";
import { PERMANENT_LOWER, PERMANENT_UPPER, PRIMARY_LOWER, PRIMARY_UPPER, isAnterior } from "@/lib/teeth";

/*
 * Each tooth is a 5-region surface map:
 *          top
 *   left [center] right
 *         bottom
 * Center = occlusal (posterior) / incisal (anterior).
 * Upper arch: top = facial, bottom = lingual. Lower arch: flipped.
 * Teeth on the patient's right (viewer's left) have mesial on the right.
 */

const BOX = 34;
const IN = 10;
const CELL = 44;

type Region = "top" | "bottom" | "left" | "right" | "center";

const PATHS: Record<Region, string> = {
  top: `M0,0 L${BOX},0 L${BOX - IN},${IN} L${IN},${IN} Z`,
  bottom: `M${IN},${BOX - IN} L${BOX - IN},${BOX - IN} L${BOX},${BOX} L0,${BOX} Z`,
  left: `M0,0 L${IN},${IN} L${IN},${BOX - IN} L0,${BOX} Z`,
  right: `M${BOX},0 L${BOX},${BOX} L${BOX - IN},${BOX - IN} L${BOX - IN},${IN} Z`,
  center: `M${IN},${IN} L${BOX - IN},${IN} L${BOX - IN},${BOX - IN} L${IN},${BOX - IN} Z`,
};

function patientRightSide(t: string) {
  if (/^\d+$/.test(t)) {
    const n = Number(t);
    return n <= 8 || n >= 25;
  }
  return "ABCDEPQRST".includes(t);
}

function isUpper(t: string) {
  if (/^\d+$/.test(t)) return Number(t) <= 16;
  return "ABCDEFGHIJ".includes(t);
}

/** Which surface letters a region represents for this tooth (facial accepts B or F, center accepts O or I). */
export function regionSurfaces(t: string, r: Region): string[] {
  const right = patientRightSide(t);
  const upper = isUpper(t);
  switch (r) {
    case "center":
      return ["O", "I"];
    case "top":
      return upper ? ["B", "F"] : ["L"];
    case "bottom":
      return upper ? ["L"] : ["B", "F"];
    case "left":
      return [right ? "D" : "M"];
    case "right":
      return [right ? "M" : "D"];
  }
}

/** The letter a click on a region should toggle, given tooth type. */
export function regionLetter(t: string, r: Region): string {
  const opts = regionSurfaces(t, r);
  if (opts.length === 1) return opts[0];
  if (r === "center") return isAnterior(t) ? "I" : "O";
  return isAnterior(t) ? "F" : "B";
}

const PRIORITY = ["planned", "condition", "completed", "existing"];

function colorFor(entries: ChartRow[]): string | null {
  for (const st of PRIORITY) if (entries.some((e) => e.status === st)) return CHART_STATUS[st].color;
  return null;
}

export function Odontogram(props: {
  entries: ChartRow[];
  primary: boolean;
  selectedTooth: string | null;
  selectedSurfaces: string;
  onSelectTooth: (t: string) => void;
  onToggleSurface: (t: string, letter: string) => void;
}) {
  const { entries, primary, selectedTooth, selectedSurfaces, onSelectTooth, onToggleSurface } = props;
  const upper = primary ? PRIMARY_UPPER : PERMANENT_UPPER;
  const lower = primary ? PRIMARY_LOWER : PERMANENT_LOWER;
  const width = Math.max(upper.length, 16) * CELL;
  const offset = ((16 - upper.length) * CELL) / 2;

  const byTooth = new Map<string, ChartRow[]>();
  for (const e of entries) if (e.tooth) byTooth.set(e.tooth, [...(byTooth.get(e.tooth) ?? []), e]);

  const renderTooth = (t: string, i: number, row: 0 | 1) => {
    const x = offset + i * CELL + (CELL - BOX) / 2;
    const y = row === 0 ? 22 : 118;
    const list = byTooth.get(t) ?? [];
    const missing = list.some((e) => e.code === "X-MISSING" || ((e.code === "D7140" || e.code === "D7210") && e.status === "completed"));
    const plannedExt = list.find((e) => (e.code === "D7140" || e.code === "D7210") && e.status === "planned");
    const whole = list.filter((e) => !e.surfaces && e.code !== "X-MISSING");
    const wholeColor = colorFor(whole.filter((e) => e.category !== "diagnostic"));
    const sel = selectedTooth === t;
    const labels = whole.filter((e) => e.category !== "diagnostic").slice(0, 2);

    return (
      <g key={t} transform={`translate(${x},${y})`} className="cursor-pointer" opacity={missing ? 0.35 : 1}>
        <title>{`Tooth ${t}${list.length ? "\n" + list.map((e) => `${e.code} ${e.surfaces ?? ""} — ${CHART_STATUS[e.status].label}`).join("\n") : ""}`}</title>
        {sel && <rect x={-4} y={-4} width={BOX + 8} height={BOX + 8} rx={6} fill="#0f766e" opacity={0.12} />}
        {(Object.keys(PATHS) as Region[]).map((r) => {
          const letters = regionSurfaces(t, r);
          const hits = list.filter((e) => e.surfaces && letters.some((l) => e.surfaces!.includes(l)));
          const fill = colorFor(hits);
          const picked = sel && letters.some((l) => selectedSurfaces.includes(l));
          return (
            <path
              key={r}
              d={PATHS[r]}
              fill={picked ? "#0f766e" : fill ?? "#ffffff"}
              fillOpacity={picked ? 0.55 : fill ? 0.85 : 1}
              stroke="#9aa3af"
              strokeWidth={0.8}
              onClick={(e) => {
                e.stopPropagation();
                onToggleSurface(t, regionLetter(t, r));
              }}
            />
          );
        })}
        {wholeColor && <rect x={-1.5} y={-1.5} width={BOX + 3} height={BOX + 3} rx={3} fill="none" stroke={wholeColor} strokeWidth={2.5} pointerEvents="none" />}
        {(missing || plannedExt) && (
          <path d={`M-2,-2 L${BOX + 2},${BOX + 2} M${BOX + 2},-2 L-2,${BOX + 2}`} stroke={plannedExt ? CHART_STATUS.planned.color : "#475467"} strokeWidth={2.5} pointerEvents="none" />
        )}
        {/* tooth number */}
        <text
          x={BOX / 2}
          y={row === 0 ? -8 : BOX + 15}
          textAnchor="middle"
          className="select-none"
          fontSize={11}
          fontWeight={sel ? 700 : 500}
          fill={sel ? "#0f766e" : "#5c6370"}
          onClick={() => onSelectTooth(t)}
        >
          {t}
        </text>
        {/* whole-tooth procedure labels */}
        {labels.map((e, k) => (
          <text
            key={e.id}
            x={BOX / 2}
            y={row === 0 ? BOX + 11 + k * 10 : -5 - k * 10}
            textAnchor="middle"
            fontSize={8.5}
            fontWeight={600}
            fill={CHART_STATUS[e.status].color}
            pointerEvents="none"
          >
            {e.abbr}
          </text>
        ))}
        {/* invisible hit area for the label strip */}
        <rect x={-4} y={row === 0 ? -20 : BOX} width={BOX + 8} height={20} fill="transparent" onClick={() => onSelectTooth(t)} />
      </g>
    );
  };

  return (
    <svg viewBox={`-8 0 ${width + 16} 176`} className="w-full select-none" role="img" aria-label="Tooth chart">
      <line x1={0} x2={width} y1={88} y2={88} stroke="#e2e5ea" />
      <line x1={width / 2} x2={width / 2} y1={8} y2={168} stroke="#e2e5ea" />
      <text x={2} y={84} fontSize={9} fill="#9aa3af">Patient right</text>
      <text x={width - 2} y={84} fontSize={9} fill="#9aa3af" textAnchor="end">Patient left</text>
      {upper.map((t, i) => renderTooth(t, i, 0))}
      {lower.map((t, i) => renderTooth(t, i, 1))}
    </svg>
  );
}
