import { describe, expect, it } from "vitest";
import { addWorkingDays, labAlert, needsAttention, reopenedStatus, subtractWorkingDays, turnaroundFor, workingDaysBetween } from "./lab";

// 2026-11-23 is a Monday; Thanksgiving is Thu 2026-11-26
const TODAY = "2026-11-23";

describe("working days", () => {
  it("skips weekends and closed dates", () => {
    expect(addWorkingDays("2026-11-20", 1)).toBe("2026-11-23");
    expect(addWorkingDays(TODAY, 5)).toBe("2026-11-30");
    expect(addWorkingDays(TODAY, 5, ["2026-11-26"])).toBe("2026-12-01");
    expect(addWorkingDays(TODAY, 0)).toBe(TODAY);
    expect(subtractWorkingDays("2026-11-30", 5)).toBe(TODAY);
    expect(subtractWorkingDays("2026-12-01", 5, ["2026-11-26"])).toBe(TODAY);
  });
  it("counts between two dates either way", () => {
    expect(workingDaysBetween("2026-11-20", "2026-11-24")).toBe(2);
    expect(workingDaysBetween("2026-11-24", "2026-11-20")).toBe(-2);
    expect(workingDaysBetween(TODAY, TODAY)).toBe(0);
  });
});

describe("turnaround", () => {
  const lab = { turnaroundDays: 10, turnarounds: { D5110: 15 } };
  it("takes the longest of the case's procedures", () => {
    expect(turnaroundFor(lab, ["D2740"])).toBe(10);
    expect(turnaroundFor(lab, ["D2740", "D5110"])).toBe(15);
    expect(turnaroundFor(lab, [])).toBe(10);
  });
});

describe("lab alerts", () => {
  const base = { sentOn: null, dueOn: null, receivedOn: null };
  const at = (seatDate: string | null, turnaround = 5) => ({ today: TODAY, seatDate, turnaround });

  it("works out the send-by date before a case goes out", () => {
    expect(labAlert({ ...base, status: "created" }, at("2026-11-30"))).toMatchObject({ level: "warn", text: expect.stringContaining("Send today") });
    expect(labAlert({ ...base, status: "created" }, at("2026-11-30", 10))?.level).toBe("danger");
    expect(labAlert({ ...base, status: "created" }, at("2026-12-14"))).toEqual({ level: "info", text: "Send by 2026-12-07" });
    expect(labAlert({ ...base, status: "created" }, at(null))?.level).toBe("info");
  });

  it("flags cases overdue or due back after the seat visit", () => {
    const sent = (dueOn: string) => ({ ...base, status: "sent" as const, sentOn: "2026-11-10", dueOn });
    expect(labAlert(sent("2026-11-20"), at("2026-11-30"))).toMatchObject({ level: "danger", text: expect.stringContaining("1 working day late") });
    expect(labAlert(sent("2026-12-01"), at("2026-11-30"))?.level).toBe("danger");
    expect(labAlert(sent("2026-11-30"), at("2026-11-30"))?.level).toBe("warn");
    expect(labAlert(sent("2026-11-27"), at("2026-11-30"))?.level).toBe("ok");
    expect(labAlert(sent("2026-11-27"), at(null))?.level).toBe("info");
  });

  it("asks for a seat visit once the case is back, and goes quiet when it's done", () => {
    const back = { status: "received" as const, sentOn: "2026-11-10", dueOn: "2026-11-20", receivedOn: "2026-11-19" };
    expect(labAlert(back, at(null))?.level).toBe("warn");
    expect(labAlert(back, at("2026-11-24"))?.level).toBe("ok");
    expect(labAlert({ ...back, status: "seated" }, at(null))).toBeNull();
    expect(needsAttention(labAlert(back, at(null)))).toBe(true);
    expect(needsAttention(labAlert(back, at("2026-11-24")))).toBe(false);
  });

  it("reopens to the status its dates say", () => {
    expect(reopenedStatus({ sentOn: null, receivedOn: null, seatedOn: null })).toBe("created");
    expect(reopenedStatus({ sentOn: "2026-11-10", receivedOn: null, seatedOn: null })).toBe("sent");
    expect(reopenedStatus({ sentOn: "2026-11-10", receivedOn: "2026-11-19", seatedOn: null })).toBe("received");
  });
});
