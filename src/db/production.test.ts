import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { describe, expect, it } from "vitest";
import * as schema from "./schema";
import { recallValues, scheduledVsActual } from "./production";

const s = schema;
const MON = "2026-11-23";

async function setup() {
  const db = drizzle(new PGlite(), { schema });
  await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  const [practice] = await db.insert(s.practices).values({ name: "Smile Dental" }).returning();
  const P = practice.id;
  const [fs] = await db.insert(s.feeSchedules).values({ practiceId: P, name: "UCR" }).returning();
  await db.update(s.practices).set({ defaultFeeScheduleId: fs.id });
  const [loc] = await db.insert(s.locations).values({ practiceId: P, name: "Main" }).returning();
  const [op] = await db.insert(s.operatories).values({ practiceId: P, locationId: loc.id, name: "Op 1" }).returning();
  const [dds, hyg] = await db
    .insert(s.providers)
    .values([
      { practiceId: P, kind: "dentist", firstName: "Elena", lastName: "Reyes", abbr: "DDS1", dailyGoalCents: 500000 },
      { practiceId: P, kind: "hygienist", firstName: "Jordan", lastName: "Lee", abbr: "HYG1", dailyGoalCents: 150000 },
    ])
    .returning();
  const [prophy, exam, crown] = await db
    .insert(s.procedureCodes)
    .values([
      { practiceId: P, code: "D1110", description: "Prophy", abbr: "Pro", category: "preventive" },
      { practiceId: P, code: "D0120", description: "Exam", abbr: "Ex", category: "diagnostic" },
      { practiceId: P, code: "D2740", description: "Crown", abbr: "Crown", category: "restorative" },
    ])
    .returning();
  await db.insert(s.fees).values([
    { feeScheduleId: fs.id, procedureCodeId: prophy.id, amountCents: 11000 },
    { feeScheduleId: fs.id, procedureCodeId: exam.id, amountCents: 6500 },
  ]);
  const [cleaning, xrays] = await db
    .insert(s.recallTypes)
    .values([
      { practiceId: P, name: "Cleaning & exam", intervalMonths: 6, codes: ["D1110", "D1120"] },
      { practiceId: P, name: "Bitewings", intervalMonths: 12, codes: ["D0274"], visitFeeCents: 7500 },
    ])
    .returning();
  const [ann] = await db.insert(s.patients).values({ practiceId: P, chartNo: "1", firstName: "Ann", lastName: "Lopez" }).returning();
  return { db, P, op, dds, hyg, crown, exam, cleaning, xrays, ann };
}

describe("scheduled production", () => {
  it("values recall types from their own value or the first code's fee", async () => {
    const { db, P, cleaning, xrays } = await setup();
    expect(await recallValues(db, P)).toEqual({ [cleaning.id]: 11000, [xrays.id]: 7500 });
  });

  it("compares what was scheduled with what was done, per provider, against goal", async () => {
    const { db, P, op, dds, hyg, crown, exam, cleaning, ann } = await setup();
    const [crownVisit, recall, broken] = await db
      .insert(s.appointments)
      .values([
        { practiceId: P, patientId: ann.id, operatoryId: op.id, providerId: dds.id, date: MON, startMin: 480, durationMin: 90 },
        { practiceId: P, patientId: ann.id, operatoryId: op.id, providerId: hyg.id, date: MON, startMin: 600, durationMin: 60, recallTypeId: cleaning.id },
        { practiceId: P, patientId: ann.id, operatoryId: op.id, providerId: dds.id, date: "2026-11-24", startMin: 480, durationMin: 60, status: "broken" },
      ])
      .returning();
    await db.insert(s.chartEntries).values([
      { practiceId: P, patientId: ann.id, procedureCodeId: crown.id, status: "planned", feeCents: 125000, appointmentId: crownVisit.id, providerId: dds.id },
      { practiceId: P, patientId: ann.id, procedureCodeId: exam.id, status: "completed", feeCents: 6500, appointmentId: recall.id, providerId: dds.id, completedOn: MON },
      { practiceId: P, patientId: ann.id, procedureCodeId: crown.id, status: "planned", feeCents: 30000, appointmentId: broken.id, providerId: dds.id },
    ]);
    const rows = await scheduledVsActual(db, P, MON, "2026-11-27"); // Mon–Fri, default office hours
    const d = rows.find((r) => r.providerId === dds.id)!;
    const h = rows.find((r) => r.providerId === hyg.id)!;
    expect(d).toMatchObject({ scheduledCents: 125000 + 6500, actualCents: 6500, lostCents: 30000, days: 5, goalCents: 2500000, goalToDateCents: 2500000 });
    const midweek = await scheduledVsActual(db, P, MON, "2026-11-27", "2026-11-24");
    expect(midweek.find((r) => r.providerId === dds.id)?.goalToDateCents).toBe(1000000); // Mon and Tue
    // the recall visit had an exam attached, so it's valued by its procedures (credited to the dentist), not the estimate
    expect(h).toMatchObject({ scheduledCents: 0, estimatedCents: 0, visits: 1, goalCents: 750000 });
  });
});
