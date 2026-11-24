import type { Cas, ProviderAdjustment } from "./x12-835";

/*
 * Writes an 835 the way a payer would. Not used for real money: it makes
 * test remittances for the unit tests and the dev-only "Make a test ERA"
 * button, so the import and posting can be tried without a clearinghouse.
 */

export type BuildLine = { lineId?: number; code: string; chargeCents: number; paidCents: number; serviceDate: string; adjustments: Cas[]; allowedCents?: number; remarks?: string[] };
export type BuildClaim = { patientControl: string; status: string; payerClaimNumber: string; patient: { firstName: string; lastName: string }; memberId?: string; lines: BuildLine[]; adjustments?: Cas[]; paidCents?: number };
export type Build835 = {
  payerName: string;
  payerId: string;
  payeeName: string;
  payeeNpi: string;
  traceNumber: string;
  paymentDate: string; // YYYY-MM-DD
  method: "ACH" | "CHK" | "NON";
  controlNumber: number;
  claims: BuildClaim[];
  providerAdjustments?: ProviderAdjustment[];
};

const amt = (c: number) => (c / 100).toFixed(2);
const d8 = (iso: string) => iso.replace(/-/g, "");
const clean = (s: string) => s.toUpperCase().replace(/[*~:^]/g, " ").trim();

function casSegs(cas: Cas[]) {
  const byGroup = new Map<string, Cas[]>();
  for (const c of cas) byGroup.set(c.group, [...(byGroup.get(c.group) ?? []), c]);
  return [...byGroup.entries()].map(([g, list]) => ["CAS", g, ...list.slice(0, 6).flatMap((c) => [c.reason, amt(c.cents), ""])].join("*").replace(/\*+$/, ""));
}

export function build835(o: Build835): string {
  const ctl = String(o.controlNumber);
  const ctl9 = ctl.padStart(9, "0").slice(-9);
  const date = d8(o.paymentDate);
  const isa = [
    "ISA", "00", " ".repeat(10), "00", " ".repeat(10),
    "ZZ", clean(o.payerId).padEnd(15).slice(0, 15),
    "ZZ", "TOOTHFAIRY".padEnd(15),
    date.slice(2), "1200", "^", "00501", ctl9, "0", "T", ":",
  ].join("*");
  const segs: string[] = [];
  const S = (...el: (string | number)[]) => segs.push(el.join("*").replace(/\*+$/, ""));
  const claimPaid = (c: BuildClaim) => c.paidCents ?? c.lines.reduce((a, l) => a + l.paidCents, 0);
  const total = o.claims.reduce((a, c) => a + claimPaid(c), 0) - (o.providerAdjustments ?? []).reduce((a, p) => a + p.cents, 0);

  S("ST", "835", ctl.padStart(4, "0"), "005010X221A1");
  if (o.method === "NON") S("BPR", "H", amt(total), "C", "NON", "", "", "", "", "", "", "", "", "", "", "", date);
  else S("BPR", "I", amt(total), "C", o.method, o.method === "ACH" ? "CCP" : "", "01", "999999999", "DA", "123456", "1512345678", "", "01", "999988880", "DA", "98765", date);
  S("TRN", "1", o.traceNumber, `1${clean(o.payerId)}`);
  S("DTM", "405", date);
  S("N1", "PR", clean(o.payerName));
  S("REF", "2U", clean(o.payerId));
  S("N1", "PE", clean(o.payeeName), "XX", o.payeeNpi);
  S("LX", "1");
  for (const c of o.claims) {
    const charge = c.lines.reduce((a, l) => a + l.chargeCents, 0);
    const pr = [...(c.adjustments ?? []), ...c.lines.flatMap((l) => l.adjustments)].filter((x) => x.group === "PR").reduce((a, x) => a + x.cents, 0);
    S("CLP", c.patientControl, c.status, amt(charge), amt(claimPaid(c)), amt(pr), "12", c.payerClaimNumber);
    for (const seg of casSegs(c.adjustments ?? [])) segs.push(seg);
    S("NM1", "QC", "1", clean(c.patient.lastName), clean(c.patient.firstName), "", "", "", "MI", clean(c.memberId ?? "M000000"));
    if (c.lines[0]) S("DTM", "232", d8(c.lines[0].serviceDate));
    for (const l of c.lines) {
      S("SVC", `AD:${clean(l.code)}`, amt(l.chargeCents), amt(l.paidCents), "", "1");
      S("DTM", "472", d8(l.serviceDate));
      for (const seg of casSegs(l.adjustments)) segs.push(seg);
      if (l.lineId != null) S("REF", "6R", l.lineId);
      if (l.allowedCents != null) S("AMT", "B6", amt(l.allowedCents));
      for (const r of l.remarks ?? []) S("LQ", "HE", r);
    }
  }
  if (o.providerAdjustments?.length) S("PLB", o.payeeNpi, `${date.slice(0, 4)}1231`, ...o.providerAdjustments.flatMap((p) => [p.reference ? `${p.reason}:${p.reference}` : p.reason, amt(p.cents)]));
  S("SE", segs.length + 1, ctl.padStart(4, "0"));
  const out = [isa, ["GS", "HP", clean(o.payerId), "TOOTHFAIRY", date, "1200", ctl, "X", "005010X221A1"].join("*"), ...segs, ["GE", "1", ctl].join("*"), ["IEA", "1", ctl9].join("*")];
  return out.map((x) => x + "~").join("\n") + "\n";
}
