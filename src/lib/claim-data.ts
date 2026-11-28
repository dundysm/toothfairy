/*
 * Everything a dental claim needs, gathered in one plain object.
 * Used by the claim checker, the printable claim, and the 837D generator.
 * Money in cents, dates YYYY-MM-DD.
 */

export type Person = {
  firstName: string;
  lastName: string;
  birthDate: string | null;
  sex: "F" | "M" | "X" | "U";
  address1: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
};

export type ClaimLineData = {
  lineNo: number;
  lineId?: number; // our claim line id: sent as the line item control number (REF*6R) so the ERA matches each line back
  code: string;
  description: string;
  treatmentArea: "mouth" | "tooth" | "surface" | "quadrant" | "arch";
  tooth: string | null;
  surfaces: string | null;
  area: string | null; // UR/UL/LL/LR/U/L
  serviceDate: string | null;
  feeCents: number;
  priorPaidCents: number | null; // secondary claims: primary's payment on this line
};

export type ClaimData = {
  id: number;
  kind: "claim" | "predetermination";
  ordinal: 1 | 2;
  /** 1 original · 7 corrected (replaces an earlier claim) · 8 cancel an earlier claim */
  frequency?: "1" | "7" | "8";
  /** the payer's claim number for the claim a 7 or 8 acts on (REF*F8) */
  originalPayerClaimNumber?: string | null;
  /** remarks for the payer (NTE / ADA box 35) */
  remarks?: string | null;
  practice: {
    name: string;
    billingName: string | null;
    taxId: string | null;
    npi: string | null;
    address1: string | null;
    city: string | null;
    state: string | null;
    zip: string | null;
    phone: string | null;
    submitterId: string | null;
  };
  provider: { firstName: string; lastName: string; npi: string | null } | null;
  payer: { name: string; payerId: string | null; address: string | null };
  groupNumber: string | null;
  employer: string | null;
  memberId: string | null;
  relationship: "self" | "spouse" | "child" | "other";
  subscriber: Person;
  patient: Person & { chartNo: string };
  otherCoverage: {
    // secondary claims: the primary payer and what it paid
    payerName: string;
    payerId: string | null;
    memberId: string | null;
    groupNumber: string | null;
    relationship: "self" | "spouse" | "child" | "other";
    subscriber: Person;
    paidCents: number;
  } | null;
  lines: ClaimLineData[];
};

export const totalFee = (c: ClaimData) => c.lines.reduce((a, l) => a + l.feeCents, 0);
