import { describe, expect, it } from "vitest";
import { allocatePayment, openChargesByPatient } from "./allocate";
import { buildStatement } from "./statement";

describe("openChargesByPatient", () => {
  it("applies each patient's own credits to their oldest charges", () => {
    const m = openChargesByPatient([
      { patientId: 1, amountCents: 10000, postedOn: "2026-01-01" },
      { patientId: 1, amountCents: 5000, postedOn: "2026-02-01" },
      { patientId: 1, amountCents: -12000, postedOn: "2026-02-10" },
      { patientId: 2, amountCents: 3000, postedOn: "2026-01-15" },
    ]);
    expect(m.find((x) => x.patientId === 1)!.open).toEqual([{ postedOn: "2026-02-01", cents: 3000 }]);
    expect(m.find((x) => x.patientId === 2)!.open).toEqual([{ postedOn: "2026-01-15", cents: 3000 }]);
  });
});

describe("allocatePayment", () => {
  const family = [
    { patientId: 1, open: [{ postedOn: "2026-03-01", cents: 5000 }] },
    { patientId: 2, open: [{ postedOn: "2026-01-10", cents: 2000 }, { postedOn: "2026-04-01", cents: 4000 }] },
  ];

  it("auto pays the oldest money in the family first", () => {
    expect(allocatePayment(6000, family, { mode: "auto", fallbackPatientId: 1 })).toEqual([
      { patientId: 2, cents: 2000 },
      { patientId: 1, cents: 4000 },
    ]);
  });

  it("auto leaves any overpayment as credit on the fallback patient", () => {
    expect(allocatePayment(12000, family, { mode: "auto", fallbackPatientId: 1 })).toEqual([
      { patientId: 2, cents: 6000 },
      { patientId: 1, cents: 6000 },
    ]);
  });

  it("auto with nothing owed puts it all on the fallback patient", () => {
    expect(allocatePayment(2500, [], { mode: "auto", fallbackPatientId: 7 })).toEqual([{ patientId: 7, cents: 2500 }]);
  });

  it("custom split must add up exactly", () => {
    expect(() => allocatePayment(5000, family, { mode: "custom", amounts: [{ patientId: 1, cents: 3000 }] })).toThrow(/adds up/);
    expect(
      allocatePayment(5000, family, { mode: "custom", amounts: [{ patientId: 1, cents: 3000 }, { patientId: 2, cents: 2000 }, { patientId: 3, cents: 0 }] }),
    ).toEqual([{ patientId: 1, cents: 3000 }, { patientId: 2, cents: 2000 }]);
  });

  it("rejects zero and negative totals", () => {
    expect(() => allocatePayment(0, family, { mode: "one", patientId: 1 })).toThrow();
  });
});

describe("buildStatement", () => {
  const entries = [
    { postedOn: "2026-08-01", patient: "Ann", description: "Exam", amountCents: 10000 },
    { postedOn: "2026-09-15", patient: "Ann", description: "Payment", amountCents: -4000 },
    { postedOn: "2026-10-05", patient: "Bo", description: "Filling", amountCents: 20000 },
    { postedOn: "2026-10-20", patient: "Bo", description: "Ins write-off", amountCents: -3000 },
    { postedOn: "2026-12-01", patient: "Bo", description: "Future", amountCents: 999 },
  ];

  it("carries everything up to the last statement as previous balance", () => {
    const s = buildStatement({ entries, statementDate: "2026-11-01", lastStatementDate: "2026-09-30", pendingInsuranceCents: 9000 });
    expect(s.previousBalanceCents).toBe(6000);
    expect(s.lines.map((l) => l.description)).toEqual(["Filling", "Ins write-off"]);
    expect(s.balanceCents).toBe(23000);
    expect(s.amountDueCents).toBe(14000);
    // FIFO: the $40 payment and $30 write-off pay down the August exam; its last $30 is 92 days old
    expect(s.aging).toEqual({ current: 20000, d31_60: 0, d61_90: 0, over90: 3000 });
  });

  it("first statement looks back 60 days and never asks for less than zero", () => {
    const s = buildStatement({ entries, statementDate: "2026-11-01", lastStatementDate: null, pendingInsuranceCents: 50000 });
    expect(s.periodStart).toBe("2026-09-02");
    expect(s.previousBalanceCents).toBe(10000);
    expect(s.lines).toHaveLength(3);
    expect(s.amountDueCents).toBe(0);
  });

  it("drops a charge and its reversal when both fall in the period", () => {
    const s = buildStatement({
      entries: [
        { id: 1, postedOn: "2026-10-01", patient: "Ann", description: "Crown", amountCents: 120000 },
        { id: 2, reversesId: 1, postedOn: "2026-10-02", patient: "Ann", description: "Reversal: Crown", amountCents: -120000 },
        { id: 3, postedOn: "2026-10-03", patient: "Ann", description: "Exam", amountCents: 5000 },
      ],
      statementDate: "2026-11-01",
      lastStatementDate: "2026-09-30",
      pendingInsuranceCents: 0,
    });
    expect(s.lines.map((l) => l.description)).toEqual(["Exam"]);
    expect(s.balanceCents).toBe(5000);
  });
});
