/*
 * ANSI X12 835 (005010X221A1) — the electronic remittance advice (ERA) a
 * payer sends with (or instead of) an EOB. One interchange can carry several
 * transactions (ST..SE); each is one payment (check or EFT) covering any
 * number of claims. Pure: text in, plain objects out.
 *
 * Read: BPR (payment), TRN (trace), N1 PR/PE (payer, payee), CLP (claim),
 * CAS (adjustments), NM1*QC (patient), MOA (claim remarks), SVC (service
 * line), DTM*472 (service date), REF*6R (our line id), AMT*B6 (allowed),
 * LQ*HE (remarks), PLB (provider-level adjustments). Everything else is
 * skipped.
 */

export type Cas = { group: string; reason: string; cents: number };

export type RemitLine = {
  code: string; // procedure code as paid (SVC01)
  submittedCode: string | null; // as billed, when the payer changed it (SVC06)
  chargeCents: number;
  paidCents: number;
  units: number;
  serviceDate: string | null;
  lineControl: string | null; // REF*6R: the line id we sent
  allowedCents: number | null;
  adjustments: Cas[];
  remarks: string[];
};

export type RemitClaim = {
  patientControl: string; // CLP01: our claim number
  status: string; // CLP02: 1 primary, 2 secondary, 3 tertiary, 4 denied, 19-21 forwarded, 22 reversal, 23 not our claim
  chargeCents: number;
  paidCents: number;
  patientRespCents: number;
  payerClaimNumber: string | null;
  patient: { lastName: string; firstName: string } | null;
  statementDate: string | null; // DTM*232
  adjustments: Cas[]; // claim-level CAS
  remarks: string[]; // MOA remark codes
  lines: RemitLine[];
};

export type ProviderAdjustment = { reason: string; reference: string | null; cents: number }; // positive = taken out of the payment

export type Remittance = {
  controlNumber: string; // ST02
  handling: string; // BPR01: I payment + remittance, H notification only, ...
  paymentCents: number; // BPR02
  creditDebit: string; // BPR03: C credit, D debit
  method: string; // BPR04: ACH, CHK, BOP, FWT, NON
  paymentDate: string | null; // BPR16
  traceNumber: string | null; // TRN02
  payerName: string | null;
  payerId: string | null; // REF*2U on the payer (its payer ID), when sent
  payerTaxId: string | null; // TRN03: "1" + the payer's tax ID
  payeeName: string | null;
  payeeNpi: string | null;
  productionDate: string | null; // DTM*405
  claims: RemitClaim[];
  providerAdjustments: ProviderAdjustment[];
  /** the ST..SE segments, for de-duplication */
  text: string;
};

export class X12Error extends Error {}

const money = (v: string | undefined) => {
  if (!v || !v.trim()) return 0;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new X12Error(`Not an amount: "${v}"`);
  return Math.round(n * 100);
};
const d8 = (v: string | undefined) => (v && /^\d{8}$/.test(v) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : null);

function casOf(el: string[]): Cas[] {
  const out: Cas[] = [];
  for (let i = 2; i + 1 < el.length; i += 3) {
    if (!el[i]) continue;
    out.push({ group: el[1], reason: el[i], cents: money(el[i + 1]) });
  }
  return out;
}

export function parse835(input: string): { remittances: Remittance[]; warnings: string[] } {
  const raw = input.replace(/^﻿/, "").trimStart();
  if (!raw.startsWith("ISA") || raw.length < 106) throw new X12Error("This isn't an X12 file (it should start with ISA). Upload the 835 / ERA file from your clearinghouse.");
  const elementSep = raw[3];
  const componentSep = raw[104];
  const segmentEnd = raw[105];
  const segments = raw
    .split(segmentEnd)
    .map((s) => s.replace(/^[\r\n]+|[\r\n]+$/g, "").trim())
    .filter(Boolean);
  const warnings: string[] = [];
  const remittances: Remittance[] = [];
  let r: Remittance | null = null;
  let stText: string[] = [];
  let claim: RemitClaim | null = null;
  let line: RemitLine | null = null;
  let loop: "header" | "payer" | "payee" | "claim" = "header";
  let sawGs = false;

  const handle = (el: string[], id: string) => {
    if (!r) return;
    switch (id) {
      case "BPR":
        r.handling = el[1] ?? "";
        r.paymentCents = money(el[2]);
        r.creditDebit = el[3] ?? "C";
        r.method = el[4] ?? "";
        r.paymentDate = d8(el[16]);
        break;
      case "TRN":
        r.traceNumber = el[2] || null;
        r.payerTaxId = el[3] || null;
        break;
      case "DTM":
        if (el[1] === "405" && loop === "header") r.productionDate = d8(el[2]);
        else if (el[1] === "472" && line) line.serviceDate = d8(el[2]);
        else if ((el[1] === "232" || el[1] === "150") && claim && !line) claim.statementDate = d8(el[2]);
        break;
      case "N1":
        if (el[1] === "PR") {
          loop = "payer";
          r.payerName = el[2] || null;
        } else if (el[1] === "PE") {
          loop = "payee";
          r.payeeName = el[2] || null;
          if (el[3] === "XX") r.payeeNpi = el[4] || null;
        }
        break;
      case "REF":
        if (loop === "payer" && el[1] === "2U") r.payerId = el[2] || null;
        else if (el[1] === "6R" && line) line.lineControl = el[2] || null;
        break;
      case "LX":
        loop = "claim";
        break;
      case "CLP":
        loop = "claim";
        line = null;
        claim = { patientControl: el[1] ?? "", status: el[2] ?? "", chargeCents: money(el[3]), paidCents: money(el[4]), patientRespCents: money(el[5]), payerClaimNumber: el[7] || null, patient: null, statementDate: null, adjustments: [], remarks: [], lines: [] };
        r.claims.push(claim);
        break;
      case "CAS":
        if (line) line.adjustments.push(...casOf(el));
        else if (claim) claim.adjustments.push(...casOf(el));
        break;
      case "NM1":
        if (el[1] === "QC" && claim) claim.patient = { lastName: el[3] ?? "", firstName: el[4] ?? "" };
        break;
      case "MOA":
        if (claim) claim.remarks.push(...el.slice(3, 8).filter(Boolean));
        break;
      case "SVC": {
        if (!claim) break;
        const proc = (el[1] ?? "").split(componentSep);
        const orig = el[6] ? el[6].split(componentSep) : null;
        line = {
          code: proc[1] ?? proc[0] ?? "",
          submittedCode: orig ? (orig[1] ?? null) : null,
          chargeCents: money(el[2]),
          paidCents: money(el[3]),
          units: Number(el[5] || el[7] || 1) || 1,
          serviceDate: null,
          lineControl: null,
          allowedCents: null,
          adjustments: [],
          remarks: [],
        };
        claim.lines.push(line);
        break;
      }
      case "AMT":
        if (el[1] === "B6" && line) line.allowedCents = money(el[2]);
        break;
      case "LQ":
        if (line && el[2]) line.remarks.push(el[2]);
        break;
      case "PLB":
        // PLB*provider*date*reason:ref*amount*reason:ref*amount...
        for (let i = 3; i + 1 < el.length; i += 2) {
          if (!el[i]) continue;
          const [reason, reference] = el[i].split(componentSep);
          r.providerAdjustments.push({ reason, reference: reference || null, cents: money(el[i + 1]) });
        }
        claim = null;
        line = null;
        break;
    }
  };

  for (const seg of segments) {
    const el = seg.split(elementSep);
    const id = el[0];
    if (r) stText.push(seg);
    switch (id) {
      case "GS":
        sawGs = true;
        if (el[1] && el[1] !== "HP") warnings.push(`Functional group ${el[1]} isn't a remittance (HP); skipped what it holds`);
        break;
      case "ST":
        if (el[1] !== "835") {
          warnings.push(`Skipped a ${el[1]} transaction — only 835 remittances are read`);
          r = null;
          break;
        }
        r = { controlNumber: el[2] ?? "", handling: "", paymentCents: 0, creditDebit: "C", method: "", paymentDate: null, traceNumber: null, payerName: null, payerId: null, payerTaxId: null, payeeName: null, payeeNpi: null, productionDate: null, claims: [], providerAdjustments: [], text: "" };
        stText = [seg];
        claim = null;
        line = null;
        loop = "header";
        break;
      case "SE":
        if (r) {
          r.text = stText.join("~");
          remittances.push(r);
        }
        r = null;
        claim = null;
        line = null;
        break;
      default:
        if (!r) break;
        handle(el, id);
    }
  }
  if (!sawGs) warnings.push("No GS segment found; read the file anyway");
  if (!remittances.length) throw new X12Error("No 835 remittance found in this file.");
  return { remittances, warnings };
}

/** Claim adjustment reason codes (CARC) staff see most, in plain words. */
const CARC: Record<string, string> = {
  "1": "deductible",
  "2": "coinsurance",
  "3": "copay",
  "4": "procedure code doesn't fit the modifier",
  "5": "procedure code doesn't fit the place of service",
  "16": "claim is missing information",
  "18": "duplicate claim",
  "22": "another payer may be primary",
  "23": "paid by the prior payer",
  "24": "covered by a capitation agreement",
  "26": "service before coverage started",
  "27": "service after coverage ended",
  "29": "filed too late",
  "31": "patient isn't covered by this payer",
  "45": "fee is more than the allowed amount",
  "49": "routine service not covered",
  "50": "not medically necessary",
  "96": "not covered",
  "97": "included in another service",
  "107": "related service wasn't paid",
  "109": "not covered by this payer; send to the right one",
  "119": "annual maximum reached",
  "129": "earlier payment adjusted",
  "131": "claim-specific negotiated discount",
  "151": "more services than the plan allows",
  "167": "diagnosis not covered",
  "170": "not paid when done by this kind of provider",
  "181": "invalid procedure code",
  "187": "patient's health savings account paid",
  "197": "no pre-authorization",
  "204": "not covered under the patient's current plan",
  "222": "exceeds the plan's limit for this period",
  "242": "provider not in network",
  "253": "sequestration (federal reduction)",
  "B7": "provider not certified for this service",
  "B13": "already paid on another claim",
};

export function carcText(reason: string) {
  return CARC[reason] ?? "see the payer's remittance";
}

export const GROUP_LABEL: Record<string, string> = {
  CO: "write-off (contract)",
  PR: "patient owes",
  OA: "other",
  PI: "payer reduction",
  CR: "correction",
};

/** Provider-level adjustment reasons (PLB). */
export const PLB_LABEL: Record<string, string> = {
  L6: "interest paid",
  WO: "overpayment recovered",
  FB: "forwarding balance",
  "72": "authorized return",
  CS: "adjustment",
  J1: "non-reimbursable",
  IR: "IRS withholding",
};

export const CLAIM_STATUS_LABEL: Record<string, string> = {
  "1": "Processed as primary",
  "2": "Processed as secondary",
  "3": "Processed as tertiary",
  "4": "Denied",
  "19": "Primary, forwarded to another payer",
  "20": "Secondary, forwarded to another payer",
  "21": "Tertiary, forwarded to another payer",
  "22": "Reversal of an earlier payment",
  "23": "Not our claim, forwarded",
};

export const METHOD_LABEL: Record<string, string> = { ACH: "EFT", CHK: "Check", NON: "No payment", BOP: "EFT or check", FWT: "Wire" };
