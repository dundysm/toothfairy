import { describe, expect, it } from "vitest";
import { estimate, type CoverageInput } from "./estimate";

const plan = (over: Partial<CoverageInput> = {}): CoverageInput => ({
  coverage: { diagnostic: 100, preventive: 100, restorative: 80, prosthodontics: 50 },
  deductibleExempt: ["diagnostic", "preventive"],
  deductibleCents: 5000,
  annualMaxCents: 150000,
  usedCents: 0,
  deductibleMetCents: 0,
  ...over,
});

describe("estimate", () => {
  it("pays preventive at 100% with no deductible", () => {
    const r = estimate([{ id: 1, procedureCodeId: 1, category: "preventive", feeCents: 11000 }], plan());
    expect(r.lines[0]).toMatchObject({ primaryCents: 11000, patientCents: 0, deductibleCents: 0 });
  });

  it("applies the deductible once, to the first non-exempt line", () => {
    const r = estimate(
      [
        { id: 1, procedureCodeId: 1, category: "restorative", feeCents: 24500 },
        { id: 2, procedureCodeId: 1, category: "restorative", feeCents: 24500 },
      ],
      plan(),
    );
    // line 1: (245 - 50) * 80% = 156.00 ; line 2: 245 * 80% = 196.00
    expect(r.lines[0]).toMatchObject({ deductibleCents: 5000, primaryCents: 15600, patientCents: 8900 });
    expect(r.lines[1]).toMatchObject({ deductibleCents: 0, primaryCents: 19600, patientCents: 4900 });
    expect(r.remaining.primaryDeductibleCents).toBe(0);
  });

  it("respects a deductible already met this year", () => {
    const r = estimate([{ id: 1, procedureCodeId: 1, category: "restorative", feeCents: 10000 }], plan({ deductibleMetCents: 5000 }));
    expect(r.lines[0].primaryCents).toBe(8000);
  });

  it("caps at the remaining annual max and notes it", () => {
    const r = estimate(
      [{ id: 1, procedureCodeId: 1, category: "prosthodontics", feeCents: 125000 }],
      plan({ usedCents: 140000, deductibleMetCents: 5000 }),
    );
    expect(r.lines[0].primaryCents).toBe(10000);
    expect(r.lines[0].patientCents).toBe(115000);
    expect(r.lines[0].notes.join()).toMatch(/annual max/);
    expect(r.remaining.primaryMaxCents).toBe(0);
  });

  it("uses the PPO fee as the allowed amount and writes off the difference", () => {
    const r = estimate(
      [{ id: 1, procedureCodeId: 7, category: "restorative", feeCents: 24500 }],
      plan({ allowedFees: { 7: 19500 }, deductibleMetCents: 5000 }),
    );
    expect(r.lines[0]).toMatchObject({ allowedCents: 19500, writeoffCents: 5000, primaryCents: 15600, patientCents: 3900 });
  });

  it("ignores a plan fee higher than the office fee", () => {
    const r = estimate([{ id: 1, procedureCodeId: 7, category: "preventive", feeCents: 10000 }], plan({ allowedFees: { 7: 12000 } }));
    expect(r.lines[0]).toMatchObject({ allowedCents: 10000, writeoffCents: 0 });
  });

  it("treats uncovered categories as patient responsibility", () => {
    const r = estimate([{ id: 1, procedureCodeId: 1, category: "orthodontics", feeCents: 50000 }], plan());
    expect(r.lines[0]).toMatchObject({ primaryCents: 0, patientCents: 50000, coveragePct: 0 });
  });

  it("coordinates secondary: pays its normal benefit up to what primary left", () => {
    const r = estimate(
      [{ id: 1, procedureCodeId: 1, category: "restorative", feeCents: 20000 }],
      plan({ deductibleMetCents: 5000 }),
      plan({ deductibleMetCents: 5000 }),
    );
    // primary 160, remaining 40, secondary normal 160 -> pays 40
    expect(r.lines[0]).toMatchObject({ primaryCents: 16000, secondaryCents: 4000, patientCents: 0 });
  });

  it("with no insurance the patient owes the full fee", () => {
    const r = estimate([{ id: 1, procedureCodeId: 1, category: "restorative", feeCents: 20000 }]);
    expect(r.totals).toMatchObject({ insuranceCents: 0, patientCents: 20000 });
  });

  it("no annual max means no cap", () => {
    const r = estimate([{ id: 1, procedureCodeId: 1, category: "prosthodontics", feeCents: 500000 }], plan({ annualMaxCents: null, deductibleMetCents: 5000 }));
    expect(r.lines[0].primaryCents).toBe(250000);
  });
});
