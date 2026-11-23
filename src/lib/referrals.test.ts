import { describe, expect, it } from "vitest";
import { referralAlert, referralNeedsAttention, sourceBucket } from "./referrals";

const TODAY = "2026-11-23";
const base = { visitOn: null, lastFollowUpOn: null };

describe("referral follow-up", () => {
  it("asks for a call when nobody booked, sooner for urgent referrals", () => {
    expect(referralAlert({ ...base, status: "sent", urgency: "routine", sentOn: "2026-11-13" }, TODAY)?.level).toBe("info"); // 10 days
    expect(referralAlert({ ...base, status: "sent", urgency: "routine", sentOn: "2026-11-01" }, TODAY)).toEqual({ level: "warn", text: "Not booked 22 days after sending; check with the patient" });
    expect(referralAlert({ ...base, status: "sent", urgency: "urgent", sentOn: "2026-11-20" }, TODAY)?.level).toBe("danger");
    expect(referralAlert({ ...base, status: "sent", urgency: "urgent", sentOn: TODAY }, TODAY)?.text).toBe("Sent today; waiting for the patient to book");
  });

  it("a logged follow-up restarts the clock", () => {
    const r = { ...base, status: "sent" as const, urgency: "routine" as const, sentOn: "2026-11-01" };
    expect(referralNeedsAttention(referralAlert({ ...r, lastFollowUpOn: "2026-11-20" }, TODAY))).toBe(false);
    expect(referralNeedsAttention(referralAlert(r, TODAY))).toBe(true);
  });

  it("chases the report a week after the specialist visit", () => {
    const r = { ...base, status: "scheduled" as const, urgency: "routine" as const, sentOn: "2026-10-01" };
    expect(referralAlert({ ...r, visitOn: "2026-11-30" }, TODAY)?.level).toBe("ok");
    expect(referralAlert({ ...r, visitOn: "2026-11-20" }, TODAY)?.level).toBe("info");
    expect(referralAlert({ ...r, visitOn: "2026-11-10" }, TODAY)?.level).toBe("warn");
    expect(referralAlert({ ...r, status: "completed", visitOn: "2026-11-10" }, TODAY)).toBeNull();
  });
});

describe("sources", () => {
  it("counts a named referrer first, then the source picked", () => {
    expect(sourceBucket({ referralSource: "Google / search", referredByPatientId: 4, referredByContactId: null })).toBe("Patient");
    expect(sourceBucket({ referralSource: null, referredByPatientId: null, referredByContactId: 2 })).toBe("Doctor");
    expect(sourceBucket({ referralSource: "Website", referredByPatientId: null, referredByContactId: null })).toBe("Website");
    expect(sourceBucket({ referralSource: null, referredByPatientId: null, referredByContactId: null })).toBe("Not recorded");
  });
});
