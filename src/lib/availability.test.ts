import { describe, expect, it } from "vitest";
import { cleanHours, DEFAULT_HOURS, findSlots, matchPatient, slotIsOpen, type Busy } from "./availability";

const base = {
  fromDate: "2026-11-23", // a Monday
  days: 1,
  hours: DEFAULT_HOURS,
  closedDates: [],
  step: 30,
  durationMin: 60,
  operatoryIds: [1, 2],
  providerIds: [10],
  busy: [] as Busy[],
  earliest: { date: "2026-11-22", minutes: 0 },
};

describe("open slots", () => {
  it("offers times inside office hours that fit before lunch and closing", () => {
    const [day] = findSlots(base);
    expect(day.date).toBe("2026-11-23");
    const times = day.slots.map((s) => s.startMin);
    expect(times[0]).toBe(480);
    expect(times).toContain(660); // 11:00-12:00 fits
    expect(times).not.toContain(690); // 11:30 would run into lunch
    expect(times).toContain(780);
    expect(times[times.length - 1]).toBe(960); // 4:00-5:00 is the last
  });

  it("skips weekends, closed dates and anything before the earliest bookable time", () => {
    expect(findSlots({ ...base, fromDate: "2026-11-21", days: 2 })).toEqual([]); // Sat + Sun
    expect(findSlots({ ...base, closedDates: ["2026-11-23"] })).toEqual([]);
    const [day] = findSlots({ ...base, earliest: { date: "2026-11-23", minutes: 14 * 60 + 10 } });
    expect(day.slots[0].startMin).toBe(870); // 2:30 PM
  });

  it("needs both a free chair and a free provider", () => {
    // provider 10 is busy 9-10 in chair 1: chair 2 is free but the provider isn't
    const busy: Busy[] = [{ operatoryId: 1, providerId: 10, date: "2026-11-23", startMin: 540, durationMin: 60 }];
    const times = findSlots({ ...base, busy })[0].slots.map((s) => s.startMin);
    expect(times).not.toContain(540);
    expect(times).not.toContain(510); // 8:30-9:30 overlaps
    expect(times).toContain(600);
    // two providers: the other one takes chair 2
    const two = findSlots({ ...base, busy, providerIds: [10, 11] })[0].slots.find((s) => s.startMin === 540);
    expect(two).toEqual({ startMin: 540, operatoryId: 2, providerId: 11 });
  });

  it("re-checks a slot at booking time", () => {
    const busy: Busy[] = [{ operatoryId: 2, providerId: 11, date: "2026-11-23", startMin: 540, durationMin: 60 }];
    expect(slotIsOpen({ date: "2026-11-23", startMin: 570, durationMin: 60, operatoryId: 1, providerId: 10 }, busy)).toBe(true);
    expect(slotIsOpen({ date: "2026-11-23", startMin: 570, durationMin: 60, operatoryId: 2, providerId: 10 }, busy)).toBe(false);
    expect(slotIsOpen({ date: "2026-11-23", startMin: 570, durationMin: 60, operatoryId: 1, providerId: 11 }, busy)).toBe(false);
  });

  it("tidies office hours", () => {
    expect(cleanHours({ "1": [{ start: 780, end: 1020 }, { start: 480, end: 800 }, { start: 100, end: 105 }] })["1"]).toEqual([{ start: 480, end: 1020 }]);
  });
});

describe("matching an online booking to a patient", () => {
  const people = [
    { id: 1, firstName: "Robert", lastName: "Hale", preferredName: "Rob", birthDate: "1979-03-14", phone: "(555) 020-4410", email: "rob@example.com" },
    { id: 2, firstName: "Ana", lastName: "Silva", preferredName: null, birthDate: "2015-06-01", phone: "555-111-2222", email: null },
    { id: 3, firstName: "Ana", lastName: "Silva", preferredName: null, birthDate: "2015-06-01", phone: "555-333-4444", email: null }, // a twin
  ];
  it("matches on name and birth date, including the preferred name and accents/case", () => {
    expect(matchPatient(people, { firstName: "rob", lastName: "HALE", birthDate: "1979-03-14", phone: null, email: null })).toEqual({ kind: "one", id: 1 });
    expect(matchPatient(people, { firstName: "Robert", lastName: "Hale", birthDate: "1979-03-15", phone: null, email: null })).toEqual({ kind: "none" });
  });
  it("breaks ties by phone, and never guesses between two people", () => {
    expect(matchPatient(people, { firstName: "Ana", lastName: "Silva", birthDate: "2015-06-01", phone: "5553334444", email: null })).toEqual({ kind: "one", id: 3 });
    expect(matchPatient(people, { firstName: "Ana", lastName: "Silva", birthDate: "2015-06-01", phone: null, email: null })).toEqual({ kind: "many", ids: [2, 3] });
  });
});

describe("provider schedules", async () => {
  const { packLanes, providerAvailable, workingOn } = await import("./availability");
  const MON = "2026-11-23";
  const hyg = { hours: { ...DEFAULT_HOURS, "5": [] }, off: [] as import("./availability").TimeOff[], defaultOperatoryId: 2 };

  it("knows when a provider is working", () => {
    expect(providerAvailable(hyg, MON, 540, 600)).toEqual({ ok: true });
    expect(providerAvailable(hyg, MON, 690, 750)).toEqual({ ok: false, reason: "outside their hours" }); // over lunch
    expect(providerAvailable(hyg, "2026-11-27", 540, 600)).toEqual({ ok: false, reason: "not working that day" }); // Friday off
    const off = { ...hyg, off: [{ providerId: 1, startDate: "2026-11-23", endDate: "2026-11-24", startMin: null, endMin: null, reason: "Vacation" }] };
    expect(providerAvailable(off, MON, 540, 600)).toEqual({ ok: false, reason: "off (Vacation)" });
    const afternoon = { ...hyg, off: [{ providerId: 1, startDate: MON, endDate: MON, startMin: 780, endMin: 1020, reason: "CE course" }] };
    expect(providerAvailable(afternoon, MON, 540, 600).ok).toBe(true);
    expect(workingOn(afternoon, MON).intervals).toEqual([{ start: 480, end: 720 }]);
    expect(workingOn(off, MON)).toMatchObject({ intervals: [], off: { reason: "Vacation" } });
  });

  it("online slots only when the provider works, in their usual chair when it's free", () => {
    const afternoon = { ...hyg, off: [{ providerId: 10, startDate: MON, endDate: MON, startMin: 780, endMin: 1020, reason: "CE" }] };
    const [day] = findSlots({ ...base, fromDate: MON, providers: { 10: afternoon } });
    expect(day.slots.every((x) => x.startMin < 720)).toBe(true);
    expect(day.slots[0]).toEqual({ startMin: 480, operatoryId: 2, providerId: 10 }); // usual chair (2) over chair 1
    expect(findSlots({ ...base, fromDate: "2026-11-27", providers: { 10: hyg } })).toEqual([]);
  });

  it("flags booked visits when the provider is off, but not for running into lunch", async () => {
    const { bookedConflict } = await import("./availability");
    expect(bookedConflict(hyg, MON, 690, 780)).toBeNull(); // 11:30-1:00 runs over lunch: fine
    expect(bookedConflict(hyg, MON, 720, 780)).toBe("outside their hours"); // starts at lunch
    expect(bookedConflict(hyg, "2026-11-27", 540, 600)).toBe("not working that day");
    const course = { ...hyg, off: [{ providerId: 1, startDate: MON, endDate: MON, startMin: 840, endMin: 960, reason: "CE" }] };
    expect(bookedConflict(course, MON, 780, 900)).toBe("off (CE)"); // overlaps the course
  });

  it("lays overlapping appointments side by side", () => {
    const m = packLanes([
      { id: 1, start: 480, end: 540 },
      { id: 2, start: 510, end: 570 },
      { id: 3, start: 540, end: 600 }, // fits back in lane 0
      { id: 4, start: 660, end: 720 }, // alone
    ]);
    expect(m.get(1)).toEqual({ lane: 0, lanes: 2 });
    expect(m.get(2)).toEqual({ lane: 1, lanes: 2 });
    expect(m.get(3)).toEqual({ lane: 0, lanes: 2 });
    expect(m.get(4)).toEqual({ lane: 0, lanes: 1 });
  });
});
