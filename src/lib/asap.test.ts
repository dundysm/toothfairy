import { describe, expect, it } from "vitest";
import { fitsOpening, minutesFor, openingAt, prefsAllow, prefsLabel, reasonFor, type AsapCandidate } from "./asap";
import { DEFAULT_HOURS } from "./availability";
import { minToLabel } from "./dates";

const MON = "2026-11-23";
const hours = DEFAULT_HOURS["1"];

describe("ASAP preferences", () => {
  it("checks days and times", () => {
    expect(prefsAllow(null, MON, 480, 540)).toBe(true);
    expect(prefsAllow({ days: [2, 4] }, MON, 480, 540)).toBe(false); // Tue/Thu only
    expect(prefsAllow({ fromMin: 840 }, MON, 900, 960)).toBe(true);
    expect(prefsAllow({ fromMin: 840 }, MON, 780, 840)).toBe(false);
    expect(prefsAllow({ toMin: 720 }, MON, 660, 750)).toBe(false); // would run past noon
    expect(prefsLabel({ days: [3, 1], fromMin: 840 }, minToLabel)).toBe("Mon, Wed · after 2:00 PM");
    expect(prefsLabel({}, minToLabel)).toBe("Any time");
  });
});

describe("openings", () => {
  const day = [
    { id: 1, operatoryId: 1, providerId: 10, startMin: 480, durationMin: 60 },
    { id: 2, operatoryId: 1, providerId: 10, startMin: 600, durationMin: 60 },
  ];
  it("runs to the next appointment in the chair or the end of the block", () => {
    expect(openingAt(day, hours, 1, 540)).toEqual({ start: 540, end: 600 });
    expect(openingAt(day, hours, 1, 660)).toEqual({ start: 660, end: 720 }); // lunch
    expect(openingAt(day, hours, 1, 500)).toBeNull(); // taken
    expect(openingAt(day, hours, 1, 730)).toBeNull(); // lunch hour
    expect(openingAt(day, hours, 2, 780)).toEqual({ start: 780, end: 1020 });
  });
});

describe("who fits an opening", () => {
  const providers = [
    { id: 10, kind: "dentist" },
    { id: 11, kind: "dentist" },
    { id: 20, kind: "hygienist" },
  ];
  const c = (id: number, o: Partial<AsapCandidate>): AsapCandidate => ({ id, date: "2026-12-10", startMin: 540, durationMin: 60, providerId: 10, prefs: null, since: "2026-11-01T00:00:00Z", ...o });
  const opening = { date: MON, start: 780, end: 900 };

  it("needs a later appointment that fits the gap and the patient's preferences", () => {
    const fits = fitsOpening(
      opening,
      [
        c(1, {}),
        c(2, { durationMin: 150 }), // too long
        c(3, { date: "2026-11-20" }), // already earlier
        c(4, { prefs: { days: [5] } }), // Fridays only
        c(5, { date: MON, startMin: 960 }), // same day, later: fine
      ],
      { providers, avail: {}, dayAppts: [] },
    );
    expect(fits.map((f) => f.candidate.id).sort()).toEqual([1, 5]);
  });

  it("uses another provider of the same kind when theirs is busy, and ranks their own first", () => {
    const busy = [{ id: 99, operatoryId: 2, providerId: 10, startMin: 800, durationMin: 30 }];
    const fits = fitsOpening(opening, [c(1, { since: "2026-10-01T00:00:00Z" }), c(2, { providerId: 11, since: "2026-11-15T00:00:00Z" })], { providers, avail: {}, dayAppts: busy });
    expect(fits.map((f) => [f.candidate.id, f.providerId, f.sameProvider])).toEqual([
      [2, 11, true], // own provider free
      [1, 11, false], // Dr. 10 is busy, Dr. 11 can take it
    ]);
    // a hygiene visit never goes to a dentist
    expect(fitsOpening(opening, [c(3, { providerId: 20 })], { providers, avail: { 20: { hours: {}, off: [] } }, dayAppts: [] })).toEqual([]);
  });
});

describe("booking planned treatment", () => {
  it("adds up the time and writes the reason", () => {
    expect(minutesFor([60, 30], 10)).toBe(90);
    expect(minutesFor([25], 10)).toBe(30);
    expect(minutesFor([null], 15)).toBe(15);
    expect(reasonFor([{ abbr: "Crown", code: "D2740", tooth: "30", surfaces: null, area: null }, { abbr: "Comp", code: "D2392", tooth: "3", surfaces: "MO", area: null }])).toBe("Crown #30, MO Comp #3");
  });
});

describe("follow-up texts", () => {
  it("fit in one text with typical details", async () => {
    const { FOLLOWUP_TEMPLATES, renderTemplate, smsSegments, unknownTokens } = await import("./recall");
    const vars = { first_name: "Maria", practice: "Demo Family Dental", practice_phone: "(555) 010-2000", date: "Mon, Nov 23", time: "1:00 PM", provider: "Dr. Elena Reyes", benefits: "$1,250.00", renews: "January 1" };
    for (const t of [...FOLLOWUP_TEMPLATES.treatment, ...FOLLOWUP_TEMPLATES.asap]) {
      expect(unknownTokens(t.smsBody + t.emailBody + t.emailSubject)).toEqual([]);
      expect(smsSegments(renderTemplate(t.smsBody, vars)).segments).toBe(1);
    }
  });
});
