import { describe, expect, it } from "vitest";
import { acceptance, benefitYear, hasUsableBenefits, sortFollowup, type FollowupBenefits } from "./treatment-followup";

const b = (insuranceCents: number, patientCents: number): FollowupBenefits => ({ label: "Delta", remainingCents: 100000, deductibleLeftCents: 0, insuranceCents, patientCents, writeoffCents: 0 });
const rows = [
  { name: "Ann", totalCents: 150000, oldest: "2026-09-01", benefits: b(20000, 130000) },
  { name: "Ben", totalCents: 30000, oldest: "2026-03-01", benefits: b(24000, 6000) },
  { name: "Cara", totalCents: 90000, oldest: "2026-06-01", benefits: null }, // no insurance
];

describe("treatment follow-up", () => {
  it("sorts by treatment, benefits left, waiting time or patient share", () => {
    expect(sortFollowup(rows, "amount").map((r) => r.name)).toEqual(["Ann", "Cara", "Ben"]);
    expect(sortFollowup(rows, "benefits").map((r) => r.name)).toEqual(["Ben", "Ann", "Cara"]);
    expect(sortFollowup(rows, "oldest").map((r) => r.name)).toEqual(["Ben", "Cara", "Ann"]);
    expect(sortFollowup(rows, "patient").map((r) => r.name)).toEqual(["Ben", "Cara", "Ann"]);
    expect(rows.filter(hasUsableBenefits).map((r) => r.name)).toEqual(["Ann", "Ben"]);
  });

  it("knows when benefits renew and when it's year-end", () => {
    expect(benefitYear("2026-11-23")).toEqual({ renews: "2027-01-01", days: 39, yearEnd: true });
    expect(benefitYear("2026-06-01").yearEnd).toBe(false);
  });

  it("works out case acceptance by count and dollars", () => {
    const a = acceptance([
      { status: "accepted", totalCents: 100000 },
      { status: "completed", totalCents: 50000 },
      { status: "rejected", totalCents: 200000 },
      { status: "proposed", totalCents: 50000 },
    ]);
    expect(a).toMatchObject({ presented: 4, accepted: 2, acceptedCents: 150000, rejected: 1, open: 1, ratePct: 50, dollarRatePct: 38 });
    expect(acceptance([]).ratePct).toBeNull();
  });
});
