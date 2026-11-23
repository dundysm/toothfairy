import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { describe, expect, it } from "vitest";
import * as schema from "./schema";
import { nextHygieneFor, reappointmentReport } from "./reappointment";
import { reappointStats } from "../lib/reappointment";

const s = schema;
const TODAY = "2026-11-23";

async function setup() {
  const db = drizzle(new PGlite(), { schema });
  await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  const [practice] = await db.insert(s.practices).values({ name: "Smile Dental", timezone: "America/New_York" }).returning();
  const P = practice.id;
  const [loc] = await db.insert(s.locations).values({ practiceId: P, name: "Main" }).returning();
  const [op] = await db.insert(s.operatories).values({ practiceId: P, locationId: loc.id, name: "Hyg 1" }).returning();
  const [dds, hyg] = await db
    .insert(s.providers)
    .values([
      { practiceId: P, kind: "dentist", firstName: "Elena", lastName: "Reyes", abbr: "DDS1" },
      { practiceId: P, kind: "hygienist", firstName: "Jordan", lastName: "Lee", abbr: "HYG1" },
    ])
    .returning();
  const [prophy] = await db.insert(s.procedureCodes).values([{ practiceId: P, code: "D1110", description: "Prophy", abbr: "Pro", category: "preventive" }]).returning();
  const [cleaning] = await db.insert(s.recallTypes).values([{ practiceId: P, name: "Cleaning & exam", intervalMonths: 6, codes: ["D1110", "D1120"] }]).returning();
  const pts = await db
    .insert(s.patients)
    .values(["Ann", "Ben", "Cara", "Dev", "Eve"].map((n, i) => ({ practiceId: P, chartNo: String(i + 1), firstName: n, lastName: "Test" })))
    .returning();
  for (const p of pts) await db.insert(s.patientRecalls).values({ practiceId: P, patientId: p.id, recallTypeId: cleaning.id, assignedOn: "2025-01-01" });
  const appt = (patientId: number, date: string, status: (typeof s.appointmentStatus.enumValues)[number], createdDay: string, extra: Partial<typeof s.appointments.$inferInsert> = {}) =>
    db
      .insert(s.appointments)
      .values({ practiceId: P, patientId, operatoryId: op.id, providerId: hyg.id, date, startMin: 540, durationMin: 60, status, createdAt: new Date(`${createdDay}T16:00:00Z`), ...extra })
      .returning()
      .then((r) => r[0]);
  return { db, P, dds, hyg, prophy, cleaning, pts, appt };
}

describe("hygiene reappointment report", () => {
  it("classifies each hygiene visit by when the next one was booked, and lists who to call", async () => {
    const { db, P, dds, prophy, cleaning, pts, appt } = await setup();
    const [ann, ben, cara, dev, eve] = pts;
    // Ann: booked her next cleaning before leaving
    await appt(ann.id, "2026-11-10", "complete", "2026-05-10");
    await appt(ann.id, "2027-05-11", "scheduled", "2026-11-10");
    // Ben: called back a week later
    await appt(ben.id, "2026-11-12", "complete", "2026-05-12");
    await appt(ben.id, "2027-05-12", "confirmed", "2026-11-19");
    // Cara: booked at the visit, then cancelled it, nothing since
    await appt(cara.id, "2026-11-13", "complete", "2026-05-13");
    await appt(cara.id, "2027-05-13", "cancelled", "2026-11-13");
    // Dev: a cleaning charted with no appointment (imported history) and never rebooked
    await db.insert(s.chartEntries).values({ practiceId: P, patientId: dev.id, procedureCodeId: prophy.id, status: "completed", completedOn: "2026-11-05", providerId: dds.id, feeCents: 11000 });
    // Eve: a dentist visit is not hygiene, and her future crown visit doesn't count as a next cleaning
    await appt(eve.id, "2026-11-14", "complete", "2026-10-01", { providerId: dds.id });

    const r = await reappointmentReport(db, P, "2026-11-01", TODAY, TODAY);
    expect(r.visits.map((v) => [v.patientId, v.outcome])).toEqual([
      [dev.id, "not_booked"],
      [ann.id, "reappointed"],
      [ben.id, "booked_later"],
      [cara.id, "reappointed"],
    ]);
    expect(reappointStats(r.visits)).toMatchObject({ visits: 4, reappointed: 2, bookedLater: 1, ratePct: 50, unbookedNow: 2 });
    expect(r.call.map((c) => [c.name, c.lostBooking, c.recall?.recallTypeId])).toEqual([
      ["Dev Test", null, cleaning.id],
      ["Cara Test", "cancelled", cleaning.id],
    ]);
  });

  it("counts today's patients still in the chair, and tells the schedule whether their next visit is booked", async () => {
    const { db, P, pts, appt } = await setup();
    const [ann, ben] = pts;
    const a = await appt(ann.id, TODAY, "seated", "2026-05-01");
    const b = await appt(ben.id, TODAY, "arrived", "2026-05-01");
    await appt(ann.id, "2027-05-24", "scheduled", TODAY);
    const r = await reappointmentReport(db, P, TODAY, TODAY, TODAY);
    expect(r.visits.map((v) => [v.patientId, v.inOffice, v.outcome])).toEqual([
      [ann.id, true, "reappointed"],
      [ben.id, true, "not_booked"],
    ]);
    expect(await nextHygieneFor(db, P, [a, b])).toEqual({ [a.id]: { date: "2027-05-24", startMin: 540 }, [b.id]: null });
  });
});
