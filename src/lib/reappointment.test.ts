import { describe, expect, it } from "vitest";
import { classifyVisit, groupStats, reappointStats, toCall, type HygEvent, type HygVisit } from "./reappointment";

const visit = (patientId: number, date: string, providerId = 1): HygVisit => ({ patientId, date, providerId, appointmentId: null, inOffice: false });
const appt = (date: string, createdDay: string | null, status = "scheduled"): HygEvent => ({ appointmentId: 1, date, startMin: 540, status, createdDay });

describe("hygiene reappointment", () => {
  it("counts a visit as reappointed when the next one was booked by the end of the visit day", () => {
    const c = classifyVisit(visit(1, "2026-11-02"), [appt("2027-05-03", "2026-11-02")]);
    expect(c).toMatchObject({ outcome: "reappointed", next: { date: "2027-05-03" }, lostBooking: null, daysToBook: null });
    // booked months ahead (pre-booked two visits out) also counts
    expect(classifyVisit(visit(1, "2026-11-02"), [appt("2027-05-03", "2026-05-01")]).outcome).toBe("reappointed");
  });

  it("separates booked later and never booked, and ignores earlier visits", () => {
    expect(classifyVisit(visit(1, "2026-11-02"), [appt("2027-05-03", "2026-11-12")])).toMatchObject({ outcome: "booked_later", daysToBook: 10 });
    expect(classifyVisit(visit(1, "2026-11-02"), [appt("2026-05-01", "2026-04-01", "complete")])).toMatchObject({ outcome: "not_booked", next: null, lostBooking: null });
  });

  it("still counts a booking made at the visit if it was cancelled later, but flags that nothing is booked now", () => {
    const c = classifyVisit(visit(1, "2026-11-02"), [appt("2027-05-03", "2026-11-02", "cancelled")]);
    expect(c).toMatchObject({ outcome: "reappointed", next: null, lostBooking: "cancelled" });
    const rebooked = classifyVisit(visit(1, "2026-11-02"), [appt("2027-05-03", "2026-11-02", "broken"), appt("2027-05-20", "2027-05-04")]);
    expect(rebooked).toMatchObject({ outcome: "reappointed", next: { date: "2027-05-20" }, lostBooking: null });
  });

  it("treats a later visit with no appointment behind it as coming back, not as booked at the visit", () => {
    const c = classifyVisit(visit(1, "2026-03-02"), [{ appointmentId: null, date: "2026-09-01", startMin: null, status: "complete", createdDay: null }]);
    expect(c).toMatchObject({ outcome: "not_booked", next: { date: "2026-09-01" } });
  });

  it("works out rates, groups and the call list", () => {
    const vs = [
      classifyVisit(visit(1, "2026-11-02", 1), [appt("2027-05-03", "2026-11-02")]),
      classifyVisit(visit(2, "2026-11-03", 1), [appt("2027-05-03", "2026-11-20")]),
      classifyVisit(visit(3, "2026-11-04", 2), []),
      classifyVisit(visit(3, "2026-10-01", 2), []),
    ];
    expect(reappointStats(vs)).toEqual({ visits: 4, reappointed: 1, bookedLater: 1, notBooked: 2, ratePct: 25, bookedNowPct: 50, unbookedNow: 2 });
    expect(groupStats(vs, (v) => v.providerId ?? 0).map((g) => [g.key, g.stats.ratePct])).toEqual([[1, 50], [2, 0]]);
    expect(toCall(vs).map((v) => [v.patientId, v.date])).toEqual([[3, "2026-11-04"]]);
    expect(reappointStats([]).ratePct).toBeNull();
  });
});
