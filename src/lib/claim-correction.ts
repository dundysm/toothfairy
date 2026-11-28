import { isValidTooth, normalizeSurfaces, quadrantOf } from "./teeth";

/*
 * Corrected claims, the pure parts: what a claim's state lets you do next,
 * and checking a corrected tooth / surface / quadrant against how the code
 * is charted.
 *
 * The claim frequency code (837D CLM05-3) says what a claim is to the payer:
 *   1 original · 7 replacement of a prior claim · 8 void (cancel) a prior claim.
 * 7 and 8 must name the payer's claim number for the claim they act on (REF*F8).
 */

export type Frequency = "1" | "7" | "8";
export const FREQUENCY_LABEL: Record<Frequency, string> = { "1": "Original", "7": "Corrected (replaces an earlier claim)", "8": "Cancellation of an earlier claim" };

type Area = "mouth" | "tooth" | "surface" | "quadrant" | "arch";
export type Location = { tooth: string | null; surfaces: string | null; area: "UR" | "UL" | "LL" | "LR" | "U" | "L" | null };

/** Validate a corrected location for a line; throws a message the front desk can act on. */
export function checkLocation(code: string, treatmentArea: Area, input: { tooth?: string | null; surfaces?: string | null; area?: string | null }): Location {
  const tooth = (input.tooth ?? "").trim().toUpperCase() || null;
  const out: Location = { tooth: null, surfaces: null, area: null };
  if (treatmentArea === "tooth" || treatmentArea === "surface") {
    if (!tooth || !isValidTooth(tooth)) throw new Error(`${code}: enter a tooth number (1–32 or A–T)`);
    out.tooth = tooth;
  }
  if (treatmentArea === "surface") {
    const raw = (input.surfaces ?? "").toUpperCase().replace(/[^A-Z]/g, "");
    if (/[^MODBLFI]/.test(raw)) throw new Error(`${code}: surfaces are M, O, D, B, L, F, I`);
    out.surfaces = normalizeSurfaces(raw) || null;
    if (!out.surfaces) throw new Error(`${code}: enter at least one surface`);
  }
  if (treatmentArea === "quadrant") {
    const q = (input.area ?? "").toUpperCase() || (tooth ? quadrantOf(tooth) : null);
    if (!q || !["UR", "UL", "LL", "LR"].includes(q)) throw new Error(`${code}: pick a quadrant (UR, UL, LL, LR)`);
    out.area = q as Location["area"];
  }
  if (treatmentArea === "arch") {
    const a = (input.area ?? "").toUpperCase();
    if (a !== "U" && a !== "L") throw new Error(`${code}: pick an arch (U or L)`);
    out.area = a;
  }
  return out;
}

/** What a claim (kind "claim") can do next, by status. */
export function correctionOptions(c: { kind: string; status: string; sendMethod: string | null; payerClaimNumber: string | null; sentAt: Date | string | null }) {
  const isClaim = c.kind === "claim";
  return {
    /** payer has it: send a corrected claim that replaces it */
    correct: isClaim && ["sent", "accepted", "paid", "denied"].includes(c.status),
    /** clearinghouse / payer bounced it before taking it in: fix and send again as an original */
    rejected: c.status === "sent",
    /** no answer: send it again (same claim) */
    resend: ["sent", "accepted"].includes(c.status),
    /** voided after it went out electronically: tell the payer to cancel it */
    cancellation: isClaim && c.status === "void" && c.sentAt != null && c.sendMethod === "electronic",
    cancellationReady: !!c.payerClaimNumber,
  };
}

/** Remarks printed for the payer on a corrected claim (paper), ahead of the office's own. */
export function correctionRemark(replacesId: number | null, payerNumber: string | null) {
  if (replacesId == null) return null;
  return `Corrected claim — replaces ${payerNumber ? `payer claim #${payerNumber}` : `our claim #${replacesId}`}.`;
}
