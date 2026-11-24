import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { describe, expect, it } from "vitest";
import * as schema from "./schema";
import { asapFitsFor, asapList, attachToAppointment, earlierTimesFor, plannedFor, plansPresented, unscheduledTreatment, type UnscheduledFilters } from "./followup";

const s = schema;
const TODAY = "2026-11-23"; // Monday
const CREATED = new Date("2026-11-20T15:00:00Z"); // planned before TODAY whatever the real clock says
const ALL: UnscheduledFilters = { plan: "all", providerId: null, minCents: 0, olderThanDays: 0, hideBooked: false };

async function setup() {
  const db = drizzle(new PGlite(), { schema });
  await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  const [practice] = await db.insert(s.practices).values({ name: "Smile Dental", timezone: "America/New_York" }).returning();
  const P = practice.id;
  const [loc] = await db.insert(s.locations).values({ practiceId: P, name: "Main" }).returning();
  const [op1, op2] = await db.insert(s.operatories).values([{ practiceId: P, locationId: loc.id, name: "Op 1", sort: 1 }, { practiceId: P, locationId: loc.id, name: "Op 2", sort: 2 }]).returning();
  const [dds, dds2, hyg] = await db
    .insert(s.providers)
    .values([
      { practiceId: P, kind: "dentist", firstName: "Elena", lastName: "Reyes", abbr: "DDS1" },
      { practiceId: P, kind: "dentist", firstName: "Sam", lastName: "Whitaker", abbr: "DDS2" },
      { practiceId: P, kind: "hygienist", firstName: "Jordan", lastName: "Lee", abbr: "HYG1" },
    ])
    .returning();
  const [crown, comp] = await db
    .insert(s.procedureCodes)
    .values([
      { practiceId: P, code: "D2740", description: "Crown - porcelain/ceramic", abbr: "Crown", category: "restorative", defaultMinutes: 90 },
      { practiceId: P, code: "D2392", description: "Resin composite - two surfaces, posterior", abbr: "Comp2", category: "restorative", defaultMinutes: 40 },
    ])
    .returning();
  const [ann, ben] = await db
    .insert(s.patients)
    .values([
      { practiceId: P, chartNo: "1001", firstName: "Ann", lastName: "Lopez", phone: "555-000-1111" },
      { practiceId: P, chartNo: "1002", firstName: "Ben", lastName: "Ortiz" },
    ])
    .returning();
  return { db, P, op1, op2, dds, dds2, hyg, crown, comp, ann, ben };
}

describe("unscheduled treatment", () => {
  it("lists planned work until it's booked on a live visit, and again if that visit is cancelled", async () => {
    const { db, P, op1, dds, crown, comp, ann, ben } = await setup();
    const [accepted] = await db.insert(s.treatmentPlans).values({ practiceId: P, patientId: ann.id, status: "accepted" }).returning();
    const [rejected] = await db.insert(s.treatmentPlans).values({ practiceId: P, patientId: ben.id, status: "rejected" }).returning();
    const [e1, e2] = await db
      .insert(s.chartEntries)
      .values([
        { practiceId: P, patientId: ann.id, procedureCodeId: crown.id, tooth: "30", status: "planned", feeCents: 120000, treatmentPlanId: accepted.id, providerId: dds.id, createdAt: CREATED },
        { practiceId: P, patientId: ann.id, procedureCodeId: comp.id, tooth: "3", surfaces: "MO", status: "planned", feeCents: 21000, treatmentPlanId: accepted.id, phase: 2, createdAt: CREATED },
        { practiceId: P, patientId: ben.id, procedureCodeId: comp.id, tooth: "14", status: "planned", feeCents: 21000, treatmentPlanId: rejected.id, createdAt: CREATED },
      ])
      .returning();

    let list = await unscheduledTreatment(db, P, TODAY, ALL);
    expect(list.map((r) => [r.name, r.totalCents, r.items.length])).toEqual([["Ann Lopez", 141000, 2]]); // Ben's plan was rejected

    // book the crown
    const [visit] = await db.insert(s.appointments).values({ practiceId: P, patientId: ann.id, operatoryId: op1.id, providerId: dds.id, date: "2026-12-01", startMin: 480, durationMin: 90, reason: "Crown #30" }).returning();
    expect(await attachToAppointment(db, P, visit.id, [e1.id], TODAY)).toBe(1);
    list = await unscheduledTreatment(db, P, TODAY, ALL);
    expect(list[0].items.map((i) => i.id)).toEqual([e2.id]);
    expect(list[0].nextVisit?.date).toBe("2026-12-01");
    expect(await unscheduledTreatment(db, P, TODAY, { ...ALL, hideBooked: true })).toEqual([]);
    const planned = await plannedFor(db, P, ann.id, TODAY);
    expect(planned.find((p) => p.id === e1.id)?.scheduledDate).toBe("2026-12-01");
    // can't put the same procedure on a second visit
    const [other] = await db.insert(s.appointments).values({ practiceId: P, patientId: ann.id, operatoryId: op1.id, providerId: dds.id, date: "2026-12-08", startMin: 480, durationMin: 60 }).returning();
    await expect(attachToAppointment(db, P, other.id, [e1.id], TODAY)).rejects.toThrow(/already booked/);

    // the visit is cancelled: the crown is unscheduled again
    await db.update(s.appointments).set({ status: "cancelled" }).where(eq(s.appointments.id, visit.id));
    list = await unscheduledTreatment(db, P, TODAY, { ...ALL, plan: "accepted", minCents: 100000 });
    expect(list[0].items.map((i) => i.id).sort()).toEqual([e1.id, e2.id].sort());
  });
});

describe("ASAP list", () => {
  it("finds who fits an opening and earlier times for a visit", async () => {
    const { db, P, op1, op2, dds, dds2, hyg, ann, ben } = await setup();
    const since = new Date("2026-11-10T15:00:00Z");
    const [late] = await db
      .insert(s.appointments)
      .values({ practiceId: P, patientId: ann.id, operatoryId: op1.id, providerId: dds.id, date: "2026-12-14", startMin: 600, durationMin: 60, reason: "Crown prep", asap: true, asapSince: since, asapPrefs: { fromMin: 780 } })
      .returning();
    await db.insert(s.appointments).values({ practiceId: P, patientId: ben.id, operatoryId: op2.id, providerId: hyg.id, date: "2026-12-15", startMin: 480, durationMin: 60, asap: true, asapSince: new Date("2026-11-20T15:00:00Z") });
    // Monday: Dr. Reyes is busy 1-2 in Op 2; Op 1 is free from 1 PM until a 3 PM visit
    await db.insert(s.appointments).values([
      { practiceId: P, patientId: ben.id, operatoryId: op2.id, providerId: dds.id, date: TODAY, startMin: 780, durationMin: 60 },
      { practiceId: P, patientId: ben.id, operatoryId: op1.id, providerId: dds2.id, date: TODAY, startMin: 900, durationMin: 60 },
    ]);
    expect((await asapList(db, P, TODAY)).map((r) => r.name)).toEqual(["Ann Lopez", "Ben Ortiz"]);

    // 1 PM in Op 1: Ann fits (after 1 PM), but Dr. Reyes is busy, so Dr. Whitaker is suggested; Ben (hygiene) needs a hygienist who's free: Jordan is
    const r = await asapFitsFor(db, P, { date: TODAY, operatoryId: op1.id, startMin: 780 }, TODAY);
    expect(r.opening).toMatchObject({ start: 780, end: 900 });
    expect(r.fits.map((f) => [f.candidate.name, f.providerId, f.sameProvider])).toEqual([
      ["Ben Ortiz", hyg.id, true],
      ["Ann Lopez", dds2.id, false],
    ]);
    // the 9 AM opening is before Ann's "after 1 PM"
    const morning = await asapFitsFor(db, P, { date: TODAY, operatoryId: op1.id, startMin: 540 }, TODAY);
    expect(morning.fits.map((f) => f.candidate.name)).toEqual(["Ben Ortiz"]);

    const times = await earlierTimesFor(db, P, late.id, { date: TODAY, minutes: 0 }, 5);
    expect(times.length).toBe(5);
    expect(times.every((t) => t.startMin >= 780 && t.providerId === dds.id && t.date < "2026-12-14")).toBe(true);
    expect(times[0]).toMatchObject({ date: TODAY, startMin: 840 }); // 1-2 PM Dr. Reyes is busy
  });
});

describe("case acceptance", () => {
  it("totals each plan presented in the range from its planned and completed procedures", async () => {
    const { db, P, crown, comp, ann, ben } = await setup();
    const [a, b, old] = await db
      .insert(s.treatmentPlans)
      .values([
        { practiceId: P, patientId: ann.id, status: "accepted", createdAt: new Date(TODAY + "T15:00:00Z") },
        { practiceId: P, patientId: ben.id, status: "proposed", createdAt: new Date(TODAY + "T15:00:00Z") },
        { practiceId: P, patientId: ben.id, status: "rejected", createdAt: new Date("2026-01-05T15:00:00Z") },
      ])
      .returning();
    await db.insert(s.chartEntries).values([
      { practiceId: P, patientId: ann.id, procedureCodeId: crown.id, status: "completed", feeCents: 120000, treatmentPlanId: a.id },
      { practiceId: P, patientId: ann.id, procedureCodeId: comp.id, status: "planned", feeCents: 21000, treatmentPlanId: a.id },
      { practiceId: P, patientId: ben.id, procedureCodeId: comp.id, status: "planned", feeCents: 21000, treatmentPlanId: b.id },
      { practiceId: P, patientId: ben.id, procedureCodeId: crown.id, status: "planned", feeCents: 99999, treatmentPlanId: old.id },
    ]);
    const plans = await plansPresented(db, P, "2026-11-01", "2026-11-30");
    expect(plans.map((p) => [p.status, p.totalCents]).sort()).toEqual([["accepted", 141000], ["proposed", 21000]]);
  });
});
