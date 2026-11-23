import { describe, expect, it } from "vitest";
import { DEFAULT_HOURS } from "./availability";
import { classifyInbound, deliveryStatus, formatPhone, maybeMeantAppointment, officeOpen, phoneKey, pickPatient } from "./texting";

describe("inbound keywords", () => {
  it("treats carrier opt-out words as STOP only when they are the whole message", () => {
    for (const w of ["STOP", "stop", " Stop. ", "UNSUBSCRIBE", "Cancel", "end", "QUIT", "stopall", "Revoke", "opt out", "OPTOUT"]) expect(classifyInbound(w, false), w).toBe("stop");
    expect(classifyInbound("Please stop by tomorrow", false)).toBe("message");
    expect(classifyInbound("I need to cancel my cleaning", false)).toBe("message");
  });

  it("re-subscribes on START, and on YES only while opted out", () => {
    expect(classifyInbound("START", false)).toBe("start");
    expect(classifyInbound("unstop", true)).toBe("start");
    expect(classifyInbound("Yes", true)).toBe("start");
    expect(classifyInbound("Yes", false)).toBe("confirm");
  });

  it("recognizes HELP and short confirmations", () => {
    expect(classifyInbound("help", false)).toBe("help");
    expect(classifyInbound("Info", false)).toBe("help");
    for (const w of ["C", "c", "confirm", "Confirmed!", "y", "YES", "yep"]) expect(classifyInbound(w, false), w).toBe("confirm");
    expect(classifyInbound("Can I come Friday instead?", false)).toBe("message");
    expect(classifyInbound("ok", false)).toBe("message"); // too vague to confirm a visit
  });

  it("flags CANCEL as possibly about an appointment", () => {
    expect(maybeMeantAppointment("CANCEL")).toBe(true);
    expect(maybeMeantAppointment("cancel.")).toBe(true);
    expect(maybeMeantAppointment("STOP")).toBe(false);
    expect(maybeMeantAppointment(null)).toBe(false);
  });
});

describe("office hours for auto-replies", () => {
  // DEFAULT_HOURS: Mon–Fri 8–12 and 1–5
  it("is open across the lunch break and closed evenings, weekends and closed days", () => {
    expect(officeOpen(DEFAULT_HOURS, [], "2026-11-23", 9 * 60)).toBe(true); // Monday 9 AM
    expect(officeOpen(DEFAULT_HOURS, [], "2026-11-23", 12 * 60 + 30)).toBe(true); // lunch
    expect(officeOpen(DEFAULT_HOURS, [], "2026-11-23", 17 * 60)).toBe(false); // 5 PM sharp
    expect(officeOpen(DEFAULT_HOURS, [], "2026-11-23", 7 * 60 + 59)).toBe(false);
    expect(officeOpen(DEFAULT_HOURS, [], "2026-11-28", 10 * 60)).toBe(false); // Saturday
    expect(officeOpen(DEFAULT_HOURS, ["2026-11-26"], "2026-11-26", 10 * 60)).toBe(false); // Thanksgiving
    expect(officeOpen(null, [], "2026-11-23", 10 * 60)).toBe(false);
  });
});

describe("phones and patients", () => {
  it("matches numbers however they were typed", () => {
    expect(phoneKey("(919) 555-0148")).toBe("9195550148");
    expect(phoneKey("+1 919.555.0148")).toBe("9195550148");
    expect(phoneKey("555-0148")).toBeNull();
    expect(formatPhone("+19195550148")).toBe("(919) 555-0148");
  });

  it("picks who a shared number belongs to", () => {
    const mom = { id: 1, guarantorId: 1, status: "active" };
    const kid = { id: 2, guarantorId: 1, status: "active" };
    const dad = { id: 3, guarantorId: 3, status: "active" };
    expect(pickPatient([], null)).toBeNull();
    expect(pickPatient([kid], null)).toBe(2);
    expect(pickPatient([mom, kid], null)).toBe(1); // the guarantor who owns the number
    expect(pickPatient([mom, kid], 2)).toBe(2); // the one the office last texted
    expect(pickPatient([mom, dad], null)).toBeNull(); // two guarantors: staff decide
    expect(pickPatient([{ ...mom, status: "inactive" }, kid], null)).toBe(2);
  });

  it("maps provider delivery statuses", () => {
    expect(deliveryStatus("delivered")).toBe("delivered");
    expect(deliveryStatus("undelivered")).toBe("failed");
    expect(deliveryStatus("sent")).toBe("sent");
    expect(deliveryStatus("queued")).toBeNull();
  });
});
