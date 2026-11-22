import { describe, expect, it } from "vitest";
import {
  addMonths,
  appointmentRuleToSend,
  computeDue,
  inQuietHours,
  minutesUntil,
  recallRuleFires,
  renderTemplate,
  resolveChannel,
  smsSegments,
  toE164,
  unknownTokens,
} from "./recall";

describe("recall due dates", () => {
  it("adds months and clamps to the end of the month", () => {
    expect(addMonths("2026-05-15", 6)).toBe("2026-11-15");
    expect(addMonths("2026-08-31", 6)).toBe("2027-02-28");
    expect(addMonths("2027-08-31", 6)).toBe("2028-02-29"); // leap year
    expect(addMonths("2026-12-10", 3)).toBe("2027-03-10");
    expect(addMonths("2026-03-10", -3)).toBe("2025-12-10");
  });

  it("runs from the last qualifying visit", () => {
    expect(computeDue({ lastDone: "2026-05-20", intervalMonths: 6, dueOverride: null, overrideSetOn: null, assignedOn: "2025-01-01" })).toEqual({ due: "2026-11-20", source: "history" });
  });

  it("is due right away when the work was never done here", () => {
    expect(computeDue({ lastDone: null, intervalMonths: 6, dueOverride: null, overrideSetOn: null, assignedOn: "2026-11-02" })).toEqual({ due: "2026-11-02", source: "assigned" });
  });

  it("a hand-set date holds until the next visit, then the clock restarts", () => {
    const base = { intervalMonths: 6, dueOverride: "2027-01-15", overrideSetOn: "2026-10-01", assignedOn: "2025-01-01" };
    expect(computeDue({ ...base, lastDone: "2026-05-20" }).source).toBe("override");
    expect(computeDue({ ...base, lastDone: "2026-10-01" }).source).toBe("override"); // same day: set after the visit
    expect(computeDue({ ...base, lastDone: "2026-12-01" })).toEqual({ due: "2027-06-01", source: "history" });
  });
});

describe("reminder timing", () => {
  it("knows quiet hours", () => {
    expect(inQuietHours(7 * 60 + 59)).toBe(true);
    expect(inQuietHours(8 * 60)).toBe(false);
    expect(inQuietHours(20 * 60 + 59)).toBe(false);
    expect(inQuietHours(21 * 60)).toBe(true);
  });

  it("counts minutes to an appointment across days", () => {
    expect(minutesUntil("2026-11-22", 10 * 60, "2026-11-24", 9 * 60)).toBe(2 * 1440 - 60);
    expect(minutesUntil("2026-11-22", 10 * 60, "2026-11-22", 9 * 60)).toBe(-60);
  });

  const rules = [
    { id: 1, leadHours: 48 },
    { id: 2, leadHours: 2 },
  ];

  it("sends the 2-day reminder, then the 2-hour one", () => {
    expect(appointmentRuleToSend(rules, 47 * 60, new Set())).toBe(1);
    expect(appointmentRuleToSend(rules, 47 * 60, new Set([1]))).toBe(null);
    expect(appointmentRuleToSend(rules, 90, new Set([1]))).toBe(2);
    expect(appointmentRuleToSend(rules, 90, new Set([1, 2]))).toBe(null);
  });

  it("booked at the last minute: only the closest reminder, never the earlier one afterwards", () => {
    expect(appointmentRuleToSend(rules, 90, new Set())).toBe(2);
    expect(appointmentRuleToSend(rules, 60, new Set([2]))).toBe(null);
  });

  it("nothing for an appointment that has started or is far away", () => {
    expect(appointmentRuleToSend(rules, 0, new Set())).toBe(null);
    expect(appointmentRuleToSend(rules, 72 * 60, new Set())).toBe(null);
  });

  it("recall rules fire in a 30-day window from their date", () => {
    const due = "2026-12-15";
    expect(recallRuleFires("2026-11-30", due, 14)).toBe(false);
    expect(recallRuleFires("2026-12-01", due, 14)).toBe(true);
    expect(recallRuleFires("2026-12-30", due, 14)).toBe(true);
    expect(recallRuleFires("2026-12-31", due, 14)).toBe(false); // window closed
    expect(recallRuleFires("2027-01-14", due, -30)).toBe(true); // 30 days overdue
    expect(recallRuleFires("2027-01-13", due, -30)).toBe(false);
  });
});

describe("channel and message", () => {
  const p = { phone: "(555) 210-3344", email: "a@example.com", textOk: true, emailOk: true, contactPref: null };

  it("normalizes US numbers only", () => {
    expect(toE164("(555) 210-3344")).toBe("+15552103344");
    expect(toE164("1-555-210-3344")).toBe("+15552103344");
    expect(toE164("210-3344")).toBe(null);
    expect(toE164("(055) 210-3344")).toBe(null);
  });

  it("texts by default, emails when that's preferred, and respects consent", () => {
    expect(resolveChannel("preferred", p)).toEqual({ channel: "sms", to: "+15552103344" });
    expect(resolveChannel("preferred", { ...p, contactPref: "email" })).toEqual({ channel: "email", to: "a@example.com" });
    expect(resolveChannel("preferred", { ...p, textOk: false })).toEqual({ channel: "email", to: "a@example.com" });
    expect(resolveChannel("sms", { ...p, textOk: false })).toEqual({ channel: null, reason: "no text consent" });
    expect(resolveChannel("preferred", { ...p, contactPref: "phone" })).toEqual({ channel: null, reason: "prefers a phone call" });
    expect(resolveChannel("preferred", { ...p, textOk: false, emailOk: false })).toEqual({ channel: null, reason: "no text consent" });
  });

  it("fills tokens and leaves unknown ones visible", () => {
    expect(renderTemplate("Hi {first_name}, see you {date} at {time}. {oops}", { first_name: "Maria", date: "Tue, Nov 24", time: "9:00 AM" })).toBe("Hi Maria, see you Tue, Nov 24 at 9:00 AM. {oops}");
    expect(unknownTokens("Hi {first_name} {oops} {oops}")).toEqual(["oops"]);
  });

  it("counts text segments", () => {
    expect(smsSegments("a".repeat(160))).toEqual({ segments: 1, unicode: false, length: 160 });
    expect(smsSegments("a".repeat(161)).segments).toBe(2);
    expect(smsSegments("Hi 😀").unicode).toBe(true);
    expect(smsSegments("€".repeat(80)).segments).toBe(1); // extension chars count double: exactly 160
    expect(smsSegments("€".repeat(81)).segments).toBe(2);
  });
});

describe("default reminder texts", async () => {
  const { DEFAULT_REMINDER_RULES } = await import("../db/recall-setup");
  it("each fits in one text with a real-length confirm link and long names", () => {
    const vars = { first_name: "Alexandria", patient: "Alexandria Montgomery", practice: "Demo Family Dental", practice_phone: "(555) 010-2000", date: "Wed, Sep 30", time: "10:30 AM", provider: "Dr. Whitaker", confirm_link: "https://app.toothfairy.example/c/UbS7NZCybIqu3RcuuRmjCA", recall: "cleaning & exam", due_date: "Dec 15" };
    for (const r of DEFAULT_REMINDER_RULES.filter((x) => x.kind === "appointment")) {
      expect(smsSegments(renderTemplate(r.smsBody, vars)).segments, r.name).toBe(1);
    }
    for (const r of DEFAULT_REMINDER_RULES) expect(unknownTokens(r.smsBody + r.emailSubject + r.emailBody)).toEqual([]);
  });
});
