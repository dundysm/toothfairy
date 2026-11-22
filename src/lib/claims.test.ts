import { describe, expect, it } from "vitest";
import type { ClaimData } from "./claim-data";
import { blocking, checkClaim, npiFrom9, npiValid } from "./claim-check";
import { generate837D } from "./x12-837d";

const person = (first: string, last: string, dob = "1980-04-02") => ({
  firstName: first,
  lastName: last,
  birthDate: dob,
  sex: "F" as const,
  address1: "12 Oak Ave",
  city: "Springfield",
  state: "MD",
  zip: "21000",
});

function claim(over: Partial<ClaimData> = {}): ClaimData {
  return {
    id: 42,
    kind: "claim",
    ordinal: 1,
    practice: {
      name: "Demo Dental",
      billingName: "Demo Dental LLC",
      taxId: "123456789",
      npi: npiFrom9("123456789"),
      address1: "100 Main St",
      city: "Springfield",
      state: "MD",
      zip: "21000",
      phone: "(555) 010-2000",
      submitterId: "SUB123",
    },
    provider: { firstName: "Elena", lastName: "Reyes", npi: npiFrom9("987654321") },
    payer: { name: "Delta Dental", payerId: "DDPA1", address: null },
    groupNumber: "G-1000",
    employer: "Acme",
    memberId: "M123",
    relationship: "self",
    subscriber: person("Fatima", "Brooks"),
    patient: { ...person("Fatima", "Brooks"), chartNo: "1018" },
    otherCoverage: null,
    lines: [
      { lineNo: 1, code: "D2392", description: "Composite 2s", treatmentArea: "surface", tooth: "30", surfaces: "MO", area: null, serviceDate: "2026-11-20", feeCents: 24500, priorPaidCents: null },
      { lineNo: 2, code: "D4341", description: "SRP", treatmentArea: "quadrant", tooth: null, surfaces: null, area: "UR", serviceDate: "2026-11-20", feeCents: 26000, priorPaidCents: null },
    ],
    ...over,
  };
}

const opts = { controlNumber: 7, receiverId: "CLEARHOUSE", receiverName: "Test Clearinghouse", production: false, now: new Date(2026, 10, 21, 9, 5) };

describe("NPI", () => {
  it("validates the check digit", () => {
    expect(npiValid("1234567893")).toBe(true); // CMS documentation example
    expect(npiValid("1234567890")).toBe(false);
    expect(npiValid("123")).toBe(false);
    expect(npiValid(npiFrom9("555555555"))).toBe(true);
  });
});

describe("claim checker", () => {
  it("passes a complete claim", () => {
    expect(blocking(checkClaim(claim(), { electronic: true }))).toBe(false);
  });
  it("blocks missing NPI, member ID, tooth, surfaces", () => {
    const c = claim({
      practice: { ...claim().practice, npi: null },
      memberId: null,
      lines: [{ ...claim().lines[0], tooth: null, surfaces: null }],
    });
    const msgs = checkClaim(c).filter((i) => i.level === "error").map((i) => i.message).join(" | ");
    expect(msgs).toMatch(/Practice NPI is missing/);
    expect(msgs).toMatch(/Member/);
    expect(msgs).toMatch(/Tooth number/);
    expect(msgs).toMatch(/Surfaces/);
  });
  it("requires a payer ID only for electronic claims", () => {
    const c = claim({ payer: { name: "Paper Only Ins", payerId: null, address: null } });
    expect(blocking(checkClaim(c))).toBe(false);
    expect(blocking(checkClaim(c, { electronic: true }))).toBe(true);
  });
  it("blocks billing a charted finding", () => {
    const c = claim({ lines: [{ ...claim().lines[0], code: "X-CARIES" }] });
    expect(blocking(checkClaim(c))).toBe(true);
  });
});

describe("837D", () => {
  const segments = (x: string) => x.split("~").map((s) => s.trim()).filter(Boolean);

  it("builds a valid envelope with a correct segment count", () => {
    const out = generate837D([claim()], opts);
    const segs = segments(out);
    expect(segs[0]).toMatch(/^ISA\*/);
    expect(segs[0].length + 1).toBe(106); // ISA is fixed width incl. terminator
    expect(segs[1]).toMatch(/^GS\*HC\*SUB123\*CLEARHOUSE\*20261121\*0905\*7\*X\*005010X224A2$/);
    const st = segs.findIndex((s) => s.startsWith("ST*"));
    const se = segs.findIndex((s) => s.startsWith("SE*"));
    expect(Number(segs[se].split("*")[1])).toBe(se - st + 1);
    expect(segs.at(-1)).toBe("IEA*1*000000007");
    expect(segs[0].split("*")[15]).toBe("T");
  });

  it("encodes the claim, lines, tooth/surfaces and quadrant", () => {
    const segs = segments(generate837D([claim()], opts));
    expect(segs).toContain("CLM*42*505***11:B:1*Y*A*Y*Y");
    expect(segs).toContain("SV3*AD:D2392*245****1");
    expect(segs).toContain("TOO*JP*30*M:O");
    expect(segs).toContain("SV3*AD:D4341*260**10**1");
    expect(segs).toContain("DTP*472*D8*20261120");
    expect(segs).toContain("SBR*P*18*G-1000******CI");
    expect(segs.some((s) => s.startsWith("HL*3"))).toBe(false); // no patient loop when patient is subscriber
  });

  it("adds a patient loop for dependents", () => {
    const segs = segments(generate837D([claim({ relationship: "child", patient: { ...person("Noah", "Brooks", "2016-12-07"), chartNo: "1020" } })], opts));
    expect(segs).toContain("HL*2*1*22*1");
    expect(segs).toContain("HL*3*2*23*0");
    expect(segs).toContain("PAT*19");
    expect(segs).toContain("NM1*QC*1*BROOKS*NOAH");
  });

  it("includes prior payer payments on secondary claims", () => {
    const c = claim({
      ordinal: 2,
      otherCoverage: { payerName: "MetLife", payerId: "MET01", memberId: "X9", groupNumber: "G-2", relationship: "self", subscriber: person("Fatima", "Brooks"), paidCents: 19600 },
      lines: [{ ...claim().lines[0], priorPaidCents: 19600 }],
    });
    const segs = segments(generate837D([c], opts));
    expect(segs).toContain("AMT*D*196");
    expect(segs).toContain("SVD*MET01*196*AD:D2392**1");
    expect(segs.find((s) => s.startsWith("SBR*S"))).toBeTruthy();
  });

  it("flags predeterminations and omits service dates", () => {
    const c = claim({ kind: "predetermination", lines: claim().lines.map((l) => ({ ...l, serviceDate: null })) });
    const segs = segments(generate837D([c], opts));
    const clm = segs.find((s) => s.startsWith("CLM*"))!;
    expect(clm.split("*")[19]).toBe("PB");
    expect(segs.some((s) => s.startsWith("DTP*472"))).toBe(false);
  });

  it("strips separator characters from text", () => {
    const segs = segments(generate837D([claim({ payer: { name: "Bad*Name~Ins", payerId: "X1", address: null } })], opts));
    expect(segs).toContain("NM1*PR*2*BAD NAME INS*****PI*X1");
  });
});
