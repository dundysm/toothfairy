import { describe, expect, it } from "vitest";
import { parse835, X12Error } from "./x12-835";
import { build835 } from "./x12-835-build";
import { planRemittance, type OurClaim } from "./era";

// a payer's file, hand-written: pipe element separator, > component separator, ~ terminator, two checks in one interchange
const ISA = "ISA|00|          |00|          |ZZ|DELTADENTAL    |ZZ|TOOTHFAIRY     |261120|0930|^|00501|000000101|0|P|>";
const SAMPLE = [
  ISA,
  "GS|HP|DELTADENTAL|TOOTHFAIRY|20261120|0930|101|X|005010X221A1",
  "ST|835|0001|005010X221A1",
  "BPR|I|248.00|C|ACH|CCP|01|011000015|DA|123456789|1941234567||01|053000196|DA|0011223344|20261120",
  "TRN|1|EFT771234|1941234567",
  "DTM|405|20261119",
  "N1|PR|DELTA DENTAL OF NC",
  "REF|2U|DDNC1",
  "N1|PE|DEMO FAMILY DENTAL LLC|XX|1234567893",
  "LX|1",
  "CLP|41|1|330|228|72|12|DD2026111900041",
  "NM1|QC|1|LOPEZ|MARIA||||MI|W123456789",
  "DTM|232|20261102",
  "SVC|AD>D0120|60|48||1",
  "DTM|472|20261102",
  "CAS|CO|45|10",
  "CAS|PR|2|2",
  "REF|6R|501",
  "AMT|B6|50",
  "SVC|AD>D1110|120|90||1",
  "DTM|472|20261102",
  "CAS|CO|45|10",
  "CAS|PR|1|20",
  "REF|6R|502",
  "SVC|AD>D0274|150|90||1",
  "DTM|472|20261102",
  "CAS|CO|45|30",
  "CAS|PR|2|30",
  "LQ|HE|N130",
  "CLP|42|4|95|0|0|12|DD2026111900042",
  "CAS|CO|29|95",
  "NM1|QC|1|ORTIZ|BEN",
  "PLB|1234567893|20261231|L6|-20",
  "SE|31|0001",
  "ST|835|0002|005010X221A1",
  "BPR|H|0|C|NON|||||||||||||20261120",
  "TRN|1|NOPAY99|1941234567",
  "N1|PR|DELTA DENTAL OF NC",
  "LX|1",
  "CLP|43|22|-80|-64|0|12|DD2026100100043",
  "SE|7|0002",
  "GE|2|101",
  "IEA|1|000000101",
].join("~\n") + "~";

describe("835 parser", () => {
  it("reads separators from ISA and splits checks", () => {
    const { remittances, warnings } = parse835(SAMPLE);
    expect(warnings).toEqual([]);
    expect(remittances).toHaveLength(2);
    const [r1, r2] = remittances;
    expect(r1).toMatchObject({ paymentCents: 24800, method: "ACH", paymentDate: "2026-11-20", traceNumber: "EFT771234", payerName: "DELTA DENTAL OF NC", payerId: "DDNC1", payeeNpi: "1234567893", productionDate: "2026-11-19" });
    expect(r1.claims).toHaveLength(2);
    const c = r1.claims[0];
    expect(c).toMatchObject({ patientControl: "41", status: "1", chargeCents: 33000, paidCents: 22800, patientRespCents: 7200, payerClaimNumber: "DD2026111900041", patient: { lastName: "LOPEZ", firstName: "MARIA" } });
    expect(c.lines.map((l) => [l.code, l.chargeCents, l.paidCents, l.lineControl, l.serviceDate])).toEqual([
      ["D0120", 6000, 4800, "501", "2026-11-02"],
      ["D1110", 12000, 9000, "502", "2026-11-02"],
      ["D0274", 15000, 9000, null, "2026-11-02"],
    ]);
    expect(c.lines[1].adjustments).toEqual([{ group: "CO", reason: "45", cents: 1000 }, { group: "PR", reason: "1", cents: 2000 }]);
    expect(c.lines[0].allowedCents).toBe(5000);
    expect(c.lines[2].remarks).toEqual(["N130"]);
    expect(r1.claims[1]).toMatchObject({ status: "4", adjustments: [{ group: "CO", reason: "29", cents: 9500 }] });
    expect(r1.providerAdjustments).toEqual([{ reason: "L6", reference: null, cents: -2000 }]);
    expect(r2).toMatchObject({ handling: "H", method: "NON", paymentCents: 0 });
    expect(r2.claims[0]).toMatchObject({ status: "22", paidCents: -6400 });
    expect(r1.text).not.toEqual(r2.text);
  });

  it("rejects files that aren't X12", () => {
    expect(() => parse835("patient,amount\nann,10")).toThrow(X12Error);
  });

  it("reads back what the test writer makes", () => {
    const text = build835({
      payerName: "Acme Dental",
      payerId: "ACME1",
      payeeName: "Smile Dental",
      payeeNpi: "1234567893",
      traceNumber: "T1",
      paymentDate: "2026-11-23",
      method: "CHK",
      controlNumber: 7,
      claims: [{ patientControl: "9", status: "1", payerClaimNumber: "P9", patient: { firstName: "Ann", lastName: "Lee" }, lines: [{ lineId: 33, code: "D2392", chargeCents: 21000, paidCents: 12000, serviceDate: "2026-11-01", adjustments: [{ group: "CO", reason: "45", cents: 6000 }, { group: "PR", reason: "2", cents: 3000 }] }] }],
      providerAdjustments: [{ reason: "WO", reference: "OLD1", cents: 2000 }],
    });
    expect(text.split("~")[0]).toHaveLength(105); // ISA is fixed width; the terminator makes 106
    const { remittances } = parse835(text);
    expect(remittances[0]).toMatchObject({ paymentCents: 10000, method: "CHK", traceNumber: "T1", payerId: "ACME1" });
    expect(remittances[0].claims[0].lines[0]).toMatchObject({ lineControl: "33", paidCents: 12000, adjustments: [{ group: "CO", reason: "45", cents: 6000 }, { group: "PR", reason: "2", cents: 3000 }] });
    expect(remittances[0].providerAdjustments).toEqual([{ reason: "WO", reference: "OLD1", cents: 2000 }]);
  });
});

describe("planning an ERA", () => {
  const ours = new Map<number, OurClaim>([
    [41, { id: 41, kind: "claim", status: "sent", ordinal: 1, remittanceId: null, patientName: "Maria Lopez", totalFeeCents: 33000, lines: [
      { id: 501, code: "D0120", serviceDate: "2026-11-02", feeCents: 6000, priorPaidCents: null },
      { id: 502, code: "D1110", serviceDate: "2026-11-02", feeCents: 12000, priorPaidCents: null },
      { id: 503, code: "D0274", serviceDate: "2026-11-02", feeCents: 15000, priorPaidCents: null },
    ] }],
    [42, { id: 42, kind: "claim", status: "accepted", ordinal: 1, remittanceId: null, patientName: "Ben Ortiz", totalFeeCents: 9500, lines: [
      { id: 601, code: "D2391", serviceDate: "2026-07-01", feeCents: 9500, priorPaidCents: null },
    ] }],
  ]);

  it("plans paid, write-off, deductible and patient share per line; denials get a reason", () => {
    const [r1] = parse835(SAMPLE).remittances;
    const plan = planRemittance(r1, ours, 5);
    expect(plan.balances).toBe(true); // 228 + 0 − (−20 interest) = 248
    const [maria, ben] = plan.claims;
    expect(maria.state).toBe("ready");
    expect(maria.lines.map((l) => [l.lineId, l.paidCents, l.writeoffCents, l.deductibleCents, l.patientCents])).toEqual([
      [501, 4800, 1000, 0, 200],
      [502, 9000, 1000, 2000, 2000],
      [503, 9000, 3000, 0, 3000], // matched by code + date (no REF*6R)
    ]);
    expect(ben.state).toBe("ready");
    expect(ben.lines[0]).toMatchObject({ paidCents: 0, writeoffCents: 9500, denialReason: "CO-29: filed too late" });
  });

  it("leaves reversals, unknown claims and missing lines to a person", () => {
    const [, r2] = parse835(SAMPLE).remittances;
    expect(planRemittance(r2, ours, 6).claims[0]).toMatchObject({ state: "attention", problem: expect.stringMatching(/No claim #43/) });
    const withReversal = new Map(ours);
    withReversal.set(43, { ...ours.get(42)!, id: 43, status: "paid" });
    expect(planRemittance(r2, withReversal, 6).claims[0].problem).toMatch(/taking back an earlier payment/);

    const [r1] = parse835(SAMPLE).remittances;
    const extra = new Map(ours);
    extra.set(41, { ...ours.get(41)!, lines: [...ours.get(41)!.lines, { id: 504, code: "D0220", serviceDate: "2026-11-02", feeCents: 3000, priorPaidCents: null }] });
    expect(planRemittance(r1, extra, 5).claims[0].problem).toMatch(/left out D0220/);
  });

  it("warns when the claim was sent to a different carrier", () => {
    const [r1] = parse835(SAMPLE).remittances;
    const elsewhere = new Map(ours);
    elsewhere.set(41, { ...ours.get(41)!, carrierName: "Cigna", carrierPayerId: "62308" });
    expect(planRemittance(r1, elsewhere, 5).claims[0].warnings).toContain("Claim #41 was sent to Cigna (payer ID 62308), not payer DDNC1");
    elsewhere.set(41, { ...ours.get(41)!, carrierName: "Delta", carrierPayerId: "ddnc1" });
    expect(planRemittance(r1, elsewhere, 5).claims[0].warnings).toEqual([]);
  });

  it("knows what's already posted", () => {
    const [r1] = parse835(SAMPLE).remittances;
    const done = new Map(ours);
    done.set(41, { ...ours.get(41)!, status: "paid", remittanceId: 5 });
    done.set(42, { ...ours.get(42)!, status: "paid", remittanceId: null });
    const plan = planRemittance(r1, done, 5);
    expect(plan.claims.map((c) => c.state)).toEqual(["posted_here", "posted_before"]);
    expect(plan.ready).toHaveLength(0);
  });
});
