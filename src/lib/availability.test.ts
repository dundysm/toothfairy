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
