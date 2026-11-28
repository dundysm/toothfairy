import type { ClaimData } from "./claim-data";

/*
 * Claim checker ("scrubber"): finds what a payer would reject before the
 * claim leaves the office. Errors block sending; warnings don't.
 */

export type ClaimIssue = { level: "error" | "warning"; where: string; message: string };

/** NPI check digit: Luhn over "80840" + the first 9 digits. */
export function npiValid(npi: string | null | undefined): boolean {
  if (!npi || !/^\d{10}$/.test(npi)) return false;
  const digits = ("80840" + npi.slice(0, 9)).split("").map(Number);
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    // double every second digit from the right of the 14-digit string
    let d = digits[digits.length - 1 - i];
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return (10 - (sum % 10)) % 10 === Number(npi[9]);
}

/** Make a valid NPI from 9 digits (demo data / tests). */
export function npiFrom9(base9: string): string {
  for (let d = 0; d <= 9; d++) if (npiValid(base9 + d)) return base9 + d;
  throw new Error("unreachable");
}

const req = (v: string | null | undefined) => !!v && v.trim().length > 0;

export function checkClaim(c: ClaimData, opts: { electronic?: boolean } = {}): ClaimIssue[] {
  const out: ClaimIssue[] = [];
  const err = (where: string, message: string) => out.push({ level: "error", where, message });
  const warn = (where: string, message: string) => out.push({ level: "warning", where, message });

  // billing provider (practice)
  const p = c.practice;
  if (!req(p.billingName)) warn("Practice", "No legal billing name set — the practice name will be used");
  if (!npiValid(p.npi)) err("Practice", p.npi ? "Practice NPI is not a valid NPI" : "Practice NPI is missing (Practice settings)");
  if (!p.taxId || !/^\d{9}$/.test(p.taxId.replace(/\D/g, ""))) err("Practice", "Tax ID (EIN) must be 9 digits (Practice settings)");
  if (!req(p.address1) || !req(p.city) || !req(p.state) || !/^\d{5}(\d{4})?$/.test((p.zip ?? "").replace(/\D/g, ""))) {
    err("Practice", "Billing address is incomplete (street, city, state, ZIP)");
  }
  if (opts.electronic && !req(p.submitterId)) err("Practice", "Clearinghouse submitter ID is missing (Practice settings)");

  // treating dentist
  if (!c.provider) err("Provider", "No treating provider on the claim");
  else if (!npiValid(c.provider.npi)) err("Provider", `${c.provider.firstName} ${c.provider.lastName} has ${c.provider.npi ? "an invalid" : "no"} NPI`);

  // payer + subscriber
  if (opts.electronic && !req(c.payer.payerId)) err("Payer", `${c.payer.name} has no electronic payer ID`);
  if (!req(c.memberId)) err("Subscriber", "Member / subscriber ID is missing");
  if (!req(c.groupNumber)) warn("Subscriber", "Group number is missing");
  if (!c.subscriber.birthDate) err("Subscriber", "Subscriber date of birth is missing");
  if (!req(c.subscriber.address1) || !req(c.subscriber.city) || !req(c.subscriber.zip)) warn("Subscriber", "Subscriber address is incomplete");
  if (c.relationship !== "self" && !c.patient.birthDate) err("Patient", "Patient date of birth is missing");

  if (c.ordinal === 2 && !c.otherCoverage) err("Coordination", "Secondary claim has no primary payment information");

  // corrected / cancelled claims point at the payer's number for the earlier claim
  if (c.frequency === "7" && !req(c.originalPayerClaimNumber)) {
    if (opts.electronic) err("Correction", "Enter the payer's claim number for the original claim (from its EOB) — payers can't match a corrected claim without it");
    else warn("Correction", "No payer claim number for the original claim — add it if you have the EOB");
  }
  if (c.frequency === "8" && !req(c.originalPayerClaimNumber)) err("Cancellation", "The payer's claim number for this claim is needed to cancel it electronically");
  if (opts.electronic && (c.remarks ?? "").trim().length > 80) warn("Remarks", "Only the first 80 characters of the remarks go out electronically");

  // lines
  if (!c.lines.length) err("Procedures", "The claim has no procedures");
  for (const l of c.lines) {
    const w = `Line ${l.lineNo} (${l.code})`;
    if (l.code.startsWith("X-")) err(w, "Charted findings can't be billed");
    if (c.kind === "claim" && !l.serviceDate) err(w, "Date of service is missing");
    if ((l.treatmentArea === "tooth" || l.treatmentArea === "surface") && !l.tooth) err(w, "Tooth number is required");
    if (l.treatmentArea === "surface" && !l.surfaces) err(w, "Surfaces are required");
    if ((l.treatmentArea === "quadrant" || l.treatmentArea === "arch") && !l.area) err(w, "Quadrant / arch is required");
    if (l.feeCents <= 0) warn(w, "Fee is $0");
  }
  if (c.kind === "claim") {
    const dates = new Set(c.lines.map((l) => l.serviceDate));
    if (dates.size > 1) warn("Procedures", "Procedures from different dates — some payers want one claim per visit");
  }
  return out;
}

export const blocking = (issues: ClaimIssue[]) => issues.some((i) => i.level === "error");
