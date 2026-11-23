import { describe, expect, it } from "vitest";
import { appointmentValues, goalPercent, recallVisitValue, shortMoney, summarize, type ProdAppt } from "./production";

const DDS = 1;
const HYG = 2;

describe("scheduled production", () => {
  const appts: ProdAppt[] = [
    { id: 10, providerId: DDS, status: "scheduled", recallTypeId: null }, // crown
    { id: 11, providerId: HYG, status: "confirmed", recallTypeId: 5 }, // recall, exam attached for the dentist
    { id: 12, providerId: HYG, status: "scheduled", recallTypeId: 5 }, // recall, nothing attached
    { id: 13, providerId: DDS, status: "scheduled", recallTypeId: null }, // nothing attached, no estimate
    { id: 14, providerId: DDS, status: "broken", recallTypeId: null },
    { id: 15, providerId: DDS, status: "cancelled", recallTypeId: null },
  ];
  const procs = [
    { appointmentId: 10, providerId: DDS, status: "planned", feeCents: 125000 },
    { appointmentId: 10, providerId: null, status: "planned", feeCents: 28500 }, // no provider: the visit's
    { appointmentId: 11, providerId: HYG, status: "completed", feeCents: 11000 },
    { appointmentId: 11, providerId: DDS, status: "completed", feeCents: 6500 },
    { appointmentId: 14, providerId: DDS, status: "planned", feeCents: 24500 },
    { appointmentId: 15, providerId: DDS, status: "planned", feeCents: 99999 },
    { appointmentId: 10, providerId: DDS, status: "condition", feeCents: 77777 }, // findings don't count
  ];
  const values = appointmentValues(appts, procs, { 5: 23000 });

  it("values each visit from its procedures, or its recall type's estimate", () => {
    expect(values.get(10)).toEqual({ cents: 153500, estimated: false, byProvider: { [DDS]: 153500 } });
    expect(values.get(11)).toEqual({ cents: 17500, estimated: false, byProvider: { [HYG]: 11000, [DDS]: 6500 } });
    expect(values.get(12)).toEqual({ cents: 23000, estimated: true, byProvider: { [HYG]: 23000 } });
    expect(values.get(13)?.cents).toBe(0);
  });

  it("adds up a day: broken visits are lost, cancelled ones don't count, empty visits are flagged", () => {
    expect(summarize(appts, values)).toEqual({
      totalCents: 153500 + 17500 + 23000,
      estimatedCents: 23000,
      byProvider: { [DDS]: 160000, [HYG]: 34000 },
      visits: 4,
      emptyVisits: 1,
      lostCents: 24500,
      lostVisits: 1,
    });
  });

  it("works out recall values, goal progress and short money", () => {
    const fee = (c: string) => ({ D1110: 11000 })[c];
    expect(recallVisitValue({ visitFeeCents: null, codes: ["D1120", "D1110"] }, fee)).toBe(11000);
    expect(recallVisitValue({ visitFeeCents: 25000, codes: ["D1110"] }, fee)).toBe(25000);
    expect(recallVisitValue({ visitFeeCents: null, codes: ["X"] }, fee)).toBeNull();
    expect(goalPercent(425000, 600000)).toBe(71);
    expect(goalPercent(1000, null)).toBeNull();
    expect(shortMoney(425000)).toBe("$4.3k");
    expect(shortMoney(95000)).toBe("$950");
    expect(shortMoney(1250000)).toBe("$13k");
  });
});
