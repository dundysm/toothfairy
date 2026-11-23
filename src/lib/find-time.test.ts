import { describe, expect, it } from "vitest";
import { DEFAULT_HOURS, type Busy, type ProviderAvail } from "./availability";
import { findOpenings, type FindQuery } from "./find-time";

// 2026-11-23 is a Monday. Office: Mon–Fri 8–12 and 1–5.
const MON = "2026-11-23";
const env = (busy: Busy[] = [], providers: Record<number, ProviderAvail> = {}) => ({ hours: DEFAULT_HOURS, closedDates: ["2026-11-26"], step: 10, busy, providers });
const q = (over: Partial<FindQuery> = {}): FindQuery => ({ fromDate: MON, horizonDays: 14, durationMin: 60, providerIds: [1], operatoryIds: [10], earliest: { date: MON, minutes: 0 }, ...over });

describe("finding openings", () => {
  it("returns free stretches, split by lunch, with the latest start that still fits", () => {
    const r = findOpenings(q({ maxDays: 1 }), env([{ date: MON, operatoryId: 10, providerId: 1, startMin: 540, durationMin: 90 }]));
    expect(r.map((o) => [o.startMin, o.latestStart, o.freeUntil])).toEqual([
      [480, 480, 540], // 8:00, just fits before the 9:00 visit
      [630, 660, 720], // 10:30 until lunch
      [780, 960, 1020], // the afternoon
    ]);
  });

  it("skips closed dates, weekends and other weekdays, and respects the time window", () => {
    const thursdays = findOpenings(q({ weekdays: [4], maxDays: 2, horizonDays: 21 }), env());
    expect([...new Set(thursdays.map((o) => o.date))]).toEqual(["2026-12-03", "2026-12-10"]); // Nov 26 closed
    const afternoons = findOpenings(q({ fromMin: 15 * 60, maxDays: 1 }), env());
    expect(afternoons.map((o) => o.startMin)).toEqual([900]);
    const early = findOpenings(q({ startByMin: 9 * 60, maxDays: 1 }), env());
    expect(early.map((o) => [o.startMin, o.latestStart])).toEqual([[480, 540]]);
  });

  it("needs the provider free and working, and starts from now", () => {
    const off: Record<number, ProviderAvail> = { 1: { hours: DEFAULT_HOURS, off: [{ providerId: 1, startDate: MON, endDate: MON, startMin: null, endMin: null, reason: "CE course" }] } };
    expect(findOpenings(q({ maxDays: 1 }), env([], off))[0].date).toBe("2026-11-24");
    // busy in another chair still blocks the provider
    const elsewhere = findOpenings(q({ maxDays: 1 }), env([{ date: MON, operatoryId: 11, providerId: 1, startMin: 480, durationMin: 240 }]));
    expect(elsewhere[0].startMin).toBe(780);
    const patientBooked = findOpenings(q({ maxDays: 1, operatoryIds: [10] }), { ...env(), patientBusy: [{ date: MON, startMin: 480, durationMin: 60 }] });
    expect(patientBooked[0].startMin).toBe(540);
    const later = findOpenings(q({ maxDays: 1, earliest: { date: MON, minutes: 14 * 60 + 5 } }), env());
    expect(later[0].startMin).toBe(14 * 60 + 10);
  });

  it("offers each provider once per start time, in their usual chair, preferred provider first", () => {
    const providers: Record<number, ProviderAvail> = { 1: { hours: DEFAULT_HOURS, off: [], defaultOperatoryId: 11 }, 2: { hours: DEFAULT_HOURS, off: [] } };
    const r = findOpenings(q({ providerIds: [2, 1], operatoryIds: [10, 11], maxDays: 1, maxPerDay: 3 }), env([], providers));
    expect(r.map((o) => [o.startMin, o.providerId, o.operatoryId])).toEqual([
      [480, 2, 10],
      [480, 1, 11],
      [780, 2, 10],
    ]);
  });
});
