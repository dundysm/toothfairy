/*
 * Periodontal charting: six sites per tooth, permanent teeth 1-32.
 *
 * Sites, in storage order:  fd  f  fm  ld  l  lm
 *   (facial-distal, facial, facial-mesial, lingual-distal, lingual, lingual-mesial)
 *
 *   pd   probing depth, mm from gingival margin to base of pocket
 *   rec  recession, mm from CEJ to gingival margin; negative = margin above the
 *        CEJ (gingival overgrowth)
 *   CAL  clinical attachment loss = pd + rec
 *
 * The chart is drawn as the clinician faces the patient: upper 1 -> 16 left to
 * right, lower 32 -> 17 left to right. That decides which side of each tooth
 * box is distal.
 */

export const SITES = ["fd", "f", "fm", "ld", "l", "lm"] as const;
export type Site = (typeof SITES)[number];
export type Side = "f" | "l";

export type PerioTooth = {
  missing?: boolean;
  implant?: boolean;
  mobility?: number | null; // 0-3 (Miller)
  furcation?: { f?: number; l?: number; m?: number; d?: number }; // grade 1-3
  pd: (number | null)[]; // 6, SITES order
  rec: (number | null)[]; // 6
  bop: boolean[]; // bleeding on probing
  sup: boolean[]; // suppuration
  plaque: boolean[];
};

export type PerioTeeth = Record<string, PerioTooth>;

export const UPPER = Array.from({ length: 16 }, (_, i) => String(i + 1));
export const LOWER = Array.from({ length: 16 }, (_, i) => String(32 - i));
export const ALL_TEETH = [...UPPER, ...LOWER];

export const PD_MAX = 15;
export const REC_MIN = -5;
export const REC_MAX = 15;

export function emptyTooth(): PerioTooth {
  return { pd: Array(6).fill(null), rec: Array(6).fill(null), bop: Array(6).fill(false), sup: Array(6).fill(false), plaque: Array(6).fill(false) };
}

export function emptyChart(missing: string[] = [], implants: string[] = []): PerioTeeth {
  const out: PerioTeeth = {};
  for (const t of ALL_TEETH) {
    out[t] = emptyTooth();
    if (missing.includes(t)) out[t].missing = true;
    if (implants.includes(t)) out[t].implant = true;
  }
  return out;
}

/** Is the distal side of this tooth on the left of the chart? */
export function distalOnLeft(tooth: string): boolean {
  const n = Number(tooth);
  return n <= 8 || n >= 25;
}

/** Site indexes for one side of a tooth, in left-to-right screen order. */
export function screenSites(tooth: string, side: Side): number[] {
  const base = side === "f" ? 0 : 3; // [distal, mid, mesial]
  const dmm = [base, base + 1, base + 2];
  return distalOnLeft(tooth) ? dmm : dmm.reverse();
}

export type Cell = { tooth: string; site: number };

/**
 * The usual probing path: upper facial 1 -> 16, upper lingual 16 -> 1,
 * lower lingual 17 -> 32, lower facial 32 -> 17. Within each tooth the three
 * sites follow the direction of travel. Missing teeth are skipped.
 */
export function entryPath(teeth: PerioTeeth): Cell[] {
  const out: Cell[] = [];
  const run = (list: string[], side: Side, leftToRight: boolean) => {
    for (const tooth of list) {
      if (teeth[tooth]?.missing) continue;
      const s = screenSites(tooth, side);
      for (const site of leftToRight ? s : [...s].reverse()) out.push({ tooth, site });
    }
  };
  run(UPPER, "f", true);
  run([...UPPER].reverse(), "l", false);
  run([...LOWER].reverse(), "l", false); // 17 -> 32 travels right to left on screen
  run(LOWER, "f", true); // 32 -> 17 travels left to right
  return out;
}

export const cal = (pd: number | null, rec: number | null) => (pd == null ? null : pd + (rec ?? 0));

export type PerioSummary = {
  teethPresent: number;
  sitesProbed: number;
  meanPd: number | null;
  sites4to5: number;
  sites6plus: number;
  bopPercent: number | null;
  plaquePercent: number | null;
  supSites: number;
  maxCal: number | null;
  mobileTeeth: number;
  furcations: number;
};

export function summarize(teeth: PerioTeeth): PerioSummary {
  let present = 0, probed = 0, total = 0, s45 = 0, s6 = 0, bop = 0, plaque = 0, sup = 0, mobile = 0, furc = 0, sitesPresent = 0;
  let maxCal: number | null = null;
  for (const t of ALL_TEETH) {
    const x = teeth[t];
    if (!x || x.missing) continue;
    present++;
    sitesPresent += 6;
    if ((x.mobility ?? 0) > 0) mobile++;
    furc += Object.values(x.furcation ?? {}).filter((g) => g && g > 0).length;
    for (let i = 0; i < 6; i++) {
      if (x.bop[i]) bop++;
      if (x.plaque[i]) plaque++;
      if (x.sup[i]) sup++;
      const pd = x.pd[i];
      if (pd == null) continue;
      probed++;
      total += pd;
      if (pd >= 6) s6++;
      else if (pd >= 4) s45++;
      const c = cal(pd, x.rec[i]);
      if (c != null && (maxCal == null || c > maxCal)) maxCal = c;
    }
  }
  const pct = (n: number) => (sitesPresent ? Math.round((n / sitesPresent) * 1000) / 10 : null);
  return {
    teethPresent: present,
    sitesProbed: probed,
    meanPd: probed ? Math.round((total / probed) * 10) / 10 : null,
    sites4to5: s45,
    sites6plus: s6,
    bopPercent: pct(bop),
    plaquePercent: pct(plaque),
    supSites: sup,
    maxCal,
    mobileTeeth: mobile,
    furcations: furc,
  };
}

/** Change in probing depth per site (current − previous); only where both were probed. */
export function compare(prev: PerioTeeth, cur: PerioTeeth) {
  const delta: Record<string, (number | null)[]> = {};
  let worse = 0, better = 0;
  for (const t of ALL_TEETH) {
    const a = prev[t], b = cur[t];
    delta[t] = Array(6).fill(null);
    if (!a || !b || a.missing || b.missing) continue;
    for (let i = 0; i < 6; i++) {
      if (a.pd[i] == null || b.pd[i] == null) continue;
      const d = b.pd[i]! - a.pd[i]!;
      delta[t][i] = d;
      if (d >= 2) worse++;
      if (d <= -2) better++;
    }
  }
  return { delta, worse, better };
}

/** Coerce untrusted input into a well-formed chart (server side). Throws on bad values. */
export function sanitizeChart(input: unknown): PerioTeeth {
  if (!input || typeof input !== "object") throw new Error("Bad perio data");
  const src = input as Record<string, Partial<PerioTooth>>;
  const out: PerioTeeth = {};
  const num = (v: unknown, lo: number, hi: number, what: string) => {
    if (v == null || v === "") return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`${what} must be a whole number from ${lo} to ${hi}`);
    return n;
  };
  const six = <T>(v: unknown, f: (x: unknown) => T): T[] => {
    const a = Array.isArray(v) ? v : [];
    return Array.from({ length: 6 }, (_, i) => f(a[i]));
  };
  for (const t of ALL_TEETH) {
    const x = src[t] ?? {};
    const furc: PerioTooth["furcation"] = {};
    for (const k of ["f", "l", "m", "d"] as const) {
      const g = num(x.furcation?.[k], 0, 3, `Tooth ${t} furcation`);
      if (g) furc[k] = g;
    }
    out[t] = {
      ...(x.missing ? { missing: true } : {}),
      ...(x.implant ? { implant: true } : {}),
      mobility: num(x.mobility, 0, 3, `Tooth ${t} mobility`),
      ...(Object.keys(furc).length ? { furcation: furc } : {}),
      pd: six(x.pd, (v) => num(v, 0, PD_MAX, `Tooth ${t} probing depth`)),
      rec: six(x.rec, (v) => num(v, REC_MIN, REC_MAX, `Tooth ${t} recession`)),
      bop: six(x.bop, Boolean),
      sup: six(x.sup, Boolean),
      plaque: six(x.plaque, Boolean),
    };
  }
  return out;
}
