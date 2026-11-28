import { totalFee, type ClaimData, type Person } from "./claim-data";

/*
 * ANSI X12 837D (005010X224A2) — the electronic dental claim clearinghouses accept.
 * One interchange per file; one or more claims inside. Separators: * element,
 * : component, ^ repetition, ~ segment.
 *
 * This produces the structure clearinghouses expect for straightforward
 * claims (primary, secondary with prior payment, predetermination). Before
 * production, run files through the chosen clearinghouse's validator and
 * adjust receiver IDs / taxonomy codes per their companion guide.
 */

export type EnvelopeOptions = {
  controlNumber: number; // ISA13/IEA02, 1..999999999 — must be unique per submitter
  receiverId: string; // clearinghouse ID from their companion guide
  receiverName: string;
  production: boolean; // ISA15 P vs T
  now: Date;
  taxonomy?: string; // provider taxonomy; 1223G0001X = general practice dentist
  lineBreaks?: boolean; // readability; most clearinghouses accept either
};

const clean = (s: string | null | undefined, max = 60) =>
  (s ?? "")
    .toUpperCase()
    .replace(/[*~:^]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
const digits = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");
const amt = (cents: number) => (cents / 100).toFixed(2).replace(/\.00$/, "").replace(/(\.\d)0$/, "$1");
const d8 = (iso: string | null | undefined) => (iso ?? "").replace(/-/g, "");
const pad = (s: string, n: number) => s.slice(0, n).padEnd(n, " ");
const sex = (s: Person["sex"]) => (s === "F" || s === "M" ? s : "U");
const REL: Record<string, string> = { self: "18", spouse: "01", child: "19", other: "G8" };
// SV304 oral cavity designation
const AREA: Record<string, string> = { U: "01", L: "02", UR: "10", UL: "20", LL: "30", LR: "40" };

function ymd(d: Date) {
  const p = (n: number) => String(n).padStart(2, "0");
  return { ccyymmdd: `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`, hhmm: `${p(d.getHours())}${p(d.getMinutes())}` };
}

export function generate837D(claims: ClaimData[], o: EnvelopeOptions): string {
  if (!claims.length) throw new Error("No claims to send");
  const practice = claims[0].practice;
  const sub = clean(practice.submitterId, 15) || "UNKNOWN";
  const recv = clean(o.receiverId, 15);
  const { ccyymmdd, hhmm } = ymd(o.now);
  const ctl = String(o.controlNumber).padStart(9, "0");
  const taxonomy = o.taxonomy ?? "1223G0001X";

  const segs: string[] = [];
  const S = (...els: (string | number | null | undefined)[]) => {
    // drop trailing empty elements
    const e = els.map((x) => (x == null ? "" : String(x)));
    while (e.length > 1 && e[e.length - 1] === "") e.pop();
    segs.push(e.join("*"));
  };

  // interchange + functional group headers (not counted in SE)
  const isa = [
    "ISA", "00", pad("", 10), "00", pad("", 10),
    "ZZ", pad(sub, 15), "ZZ", pad(recv, 15),
    ccyymmdd.slice(2), hhmm, "^", "00501", ctl, "0", o.production ? "P" : "T", ":",
  ].join("*");
  const gs = ["GS", "HC", sub, recv, ccyymmdd, hhmm, String(o.controlNumber), "X", "005010X224A2"].join("*");

  // transaction set
  S("ST", "837", "0001", "005010X224A2");
  S("BHT", "0019", "00", String(o.controlNumber), ccyymmdd, hhmm, "CH");
  // 1000A submitter, 1000B receiver
  const billingName = clean(practice.billingName || practice.name);
  S("NM1", "41", "2", billingName, "", "", "", "", "46", sub);
  S("PER", "IC", billingName, "TE", digits(practice.phone));
  S("NM1", "40", "2", clean(o.receiverName), "", "", "", "", "46", recv);
  // 2000A billing provider
  let hl = 1;
  S("HL", hl, "", "20", "1");
  S("PRV", "BI", "PXC", taxonomy);
  S("NM1", "85", "2", billingName, "", "", "", "", "XX", digits(practice.npi));
  S("N3", clean(practice.address1, 55));
  S("N4", clean(practice.city, 30), clean(practice.state, 2), digits(practice.zip));
  S("REF", "EI", digits(practice.taxId));
  const billingHl = hl;

  for (const c of claims) {
    const self = c.relationship === "self";
    // 2000B subscriber
    hl++;
    const subscriberHl = hl;
    S("HL", hl, billingHl, "22", self ? "0" : "1");
    S("SBR", c.ordinal === 1 ? "P" : "S", self ? "18" : "", clean(c.groupNumber, 50), self ? "" : clean(c.employer, 60), "", "", "", "", "CI");
    personLoop("IL", c.subscriber, c.memberId);
    S("NM1", "PR", "2", clean(c.payer.name), "", "", "", "", "PI", clean(c.payer.payerId, 80));

    // 2000C patient (only when patient isn't the subscriber)
    if (!self) {
      hl++;
      S("HL", hl, subscriberHl, "23", "0");
      S("PAT", REL[c.relationship]);
      S("NM1", "QC", "1", clean(c.patient.lastName), clean(c.patient.firstName));
      S("N3", clean(c.patient.address1, 55));
      S("N4", clean(c.patient.city, 30), clean(c.patient.state, 2), digits(c.patient.zip));
      S("DMG", "D8", d8(c.patient.birthDate), sex(c.patient.sex));
    }

    // 2300 claim
    const clm = [
      "CLM",
      `${c.id}`, // patient control number — echoed back on the ERA
      amt(totalFee(c)),
      "",
      "",
      `11:B:${c.frequency ?? "1"}`, // office, dental, frequency (1 original, 7 replacement, 8 void)
      "Y", // provider signature on file
      "A", // assignment accepted
      "Y", // benefits assigned
      "Y", // release of information
    ];
    if (c.kind === "predetermination") {
      while (clm.length < 19) clm.push("");
      clm.push("PB"); // CLM19 predetermination of benefits
    }
    segs.push(clm.join("*"));
    if ((c.frequency === "7" || c.frequency === "8") && c.originalPayerClaimNumber) S("REF", "F8", clean(c.originalPayerClaimNumber, 50)); // payer claim control number of the claim being replaced / voided
    if (c.remarks?.trim()) S("NTE", "ADD", clean(c.remarks, 80));

    // 2310B rendering provider
    if (c.provider) {
      S("NM1", "82", "1", clean(c.provider.lastName), clean(c.provider.firstName), "", "", "", "XX", digits(c.provider.npi));
      S("PRV", "PE", "PXC", taxonomy);
    }

    // 2320/2330 other subscriber (secondary claims)
    if (c.otherCoverage) {
      const oc = c.otherCoverage;
      S("SBR", "P", REL[oc.relationship], clean(oc.groupNumber, 50), "", "", "", "", "", "CI");
      S("AMT", "D", amt(oc.paidCents));
      S("OI", "", "", "Y", "", "", "Y");
      S("NM1", "IL", "1", clean(oc.subscriber.lastName), clean(oc.subscriber.firstName), "", "", "", "MI", clean(oc.memberId, 80));
      S("NM1", "PR", "2", clean(oc.payerName), "", "", "", "", "PI", clean(oc.payerId, 80));
    }

    // 2400 service lines
    for (const l of c.lines) {
      S("LX", l.lineNo);
      S("SV3", `AD:${clean(l.code, 48)}`, amt(l.feeCents), "", l.area ? AREA[l.area] : "", "", "1");
      if (l.tooth) {
        const surf = (l.surfaces ?? "").split("").filter(Boolean);
        S("TOO", "JP", clean(l.tooth, 2), surf.length ? surf.slice(0, 5).join(":") : "");
      }
      if (l.serviceDate && c.kind === "claim") S("DTP", "472", "D8", d8(l.serviceDate));
      if (l.lineId != null) S("REF", "6R", String(l.lineId)); // line item control number, echoed back on the ERA
      if (c.otherCoverage && l.priorPaidCents != null) {
        S("SVD", clean(c.otherCoverage.payerId, 80), amt(l.priorPaidCents), `AD:${clean(l.code, 48)}`, "", "1");
      }
    }
  }

  const stCount = segs.length + 1; // ST..SE inclusive
  S("SE", stCount, "0001");
  const body = [isa, gs, ...segs, ["GE", "1", String(o.controlNumber)].join("*"), ["IEA", "1", ctl].join("*")];
  return body.map((x) => x + "~").join(o.lineBreaks === false ? "" : "\n") + "\n";

  function personLoop(code: string, p: Person, memberId: string | null) {
    S("NM1", code, "1", clean(p.lastName), clean(p.firstName), "", "", "", "MI", clean(memberId, 80));
    S("N3", clean(p.address1, 55));
    S("N4", clean(p.city, 30), clean(p.state, 2), digits(p.zip));
    S("DMG", "D8", d8(p.birthDate), sex(p.sex));
  }
}
