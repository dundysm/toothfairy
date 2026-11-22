/*
 * Universal numbering.
 * Permanent: 1 (upper right third molar) -> 16 (upper left), 17 (lower left) -> 32 (lower right).
 * Primary: A -> J upper (right to left), K -> T lower (left to right).
 */

export const PERMANENT_UPPER = Array.from({ length: 16 }, (_, i) => String(i + 1));
export const PERMANENT_LOWER = Array.from({ length: 16 }, (_, i) => String(32 - i)); // 32..17, drawn right->left from patient's right
export const PRIMARY_UPPER = "ABCDEFGHIJ".split("");
export const PRIMARY_LOWER = "TSRQPONMLK".split("");

export const SURFACE_ORDER = "MODBLFI";

export function isValidTooth(t: string): boolean {
  if (/^\d+$/.test(t)) {
    const n = Number(t);
    return n >= 1 && n <= 32;
  }
  return /^[A-T]$/.test(t);
}

export function isAnterior(t: string): boolean {
  if (/^\d+$/.test(t)) {
    const n = Number(t);
    return (n >= 6 && n <= 11) || (n >= 22 && n <= 27);
  }
  return "CDEFGMNOPQ".includes(t);
}

/** Normalize a surface string to canonical order, dropping invalid letters and duplicates. */
export function normalizeSurfaces(s: string | null | undefined): string {
  if (!s) return "";
  const up = s.toUpperCase();
  return SURFACE_ORDER.split("")
    .filter((c) => up.includes(c))
    .join("");
}

/** Facial is "F" on anterior teeth, "B" (buccal) on posterior; incisal "I" vs occlusal "O". */
export function surfacesForTooth(t: string): string[] {
  return isAnterior(t) ? ["M", "I", "D", "F", "L"] : ["M", "O", "D", "B", "L"];
}

export function quadrantOf(t: string): "UR" | "UL" | "LL" | "LR" | null {
  if (/^\d+$/.test(t)) {
    const n = Number(t);
    if (n <= 8) return "UR";
    if (n <= 16) return "UL";
    if (n <= 24) return "LL";
    return "LR";
  }
  const i = "ABCDEFGHIJKLMNOPQRST".indexOf(t);
  if (i < 0) return null;
  if (i < 5) return "UR";
  if (i < 10) return "UL";
  if (i < 15) return "LL";
  return "LR";
}
