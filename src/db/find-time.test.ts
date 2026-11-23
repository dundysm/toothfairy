import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { describe, expect, it } from "vitest";
import * as schema from "./schema";
import { findTimesFor, nextPhaseFor, type FindInput } from "./find-time";

const s = schema;
const MON = "2026-11-23";

async function setup() {
  const db = drizzle(new PGlite(), { schema });
  await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  const [practice] = await db.insert(s.practices).values({ name: "Smile Dental" }).returning();
  const P = practice.id;
  const [loc] = await db.insert(s.locations).values({ practiceId: P, name: "Main", slotMin: 10 }).returning();
  const [op1, hyg] = await db.insert(s.operatories).values([{ practiceId: P, locationId: loc.id, name: "Op 1", sort: 1 }, { practiceId: P, locationId: loc.id, name: "Hyg 1", sort: 2 }]).returning();
  const [dds, rdh] = await db
    .insert(s.providers)
    .values([
      { practiceId: P, kind: "dentist", firstName: "Elena", lastName: "Reyes", abbr: "DDS1", defaultOperatoryId: op1.id },
      { practiceId: P, kind: "hygienist", firstName: "Jordan", lastName: "Lee", abbr: "HYG1", defaultOperatoryId: hyg.id },
    ])
    .returning();
  const [ann] = await db.insert(s.patients).values({ practiceId: P, chartNo: "1", firstName: "Ann", lastName: "Lopez" }).returning();
  return { db, P, op1, hyg, dds, rdh, ann };
}

const base = (over: Partial<FindInput> = {}): FindInput => ({ durationMin: 60, who: { kind: "any" }, operatoryId: null, weekdays: [], window: "any", fromDate: MON, patientId: null, preferProviderId: null, ...over });

describe("find a time", () => {
  it("searches by kind of provider, in their usual chair", async () => {
    const { db, P, rdh, hyg } = await setup();
    const r = await findTimesFor(db, P, base({ who: { kind: "hygienist" } }), { date: MON, minutes: 0 });
    expect(r.openings[0]).toMatchObject({ date: MON, startMin: 480, providerId: rdh.id, operatoryId: hyg.id });
    expect(new Set(r.openings.map((o) => o.providerId))).toEqual(new Set([rdh.id]));
  });

  it("works around the dentist's bookings and the patient's own visit", async () => {
    const { db, P, dds, op1, hyg, rdh, ann } = await setup();
    await db.insert(s.appointments).values([
      { practiceId: P, patientId: ann.id, operatoryId: hyg.id, providerId: rdh.id, date: MON, startMin: 480, durationMin: 60 }, // Ann's cleaning 8–9
      { practiceId: P, patientId: ann.id, operatoryId: op1.id, providerId: dds.id, date: MON, startMin: 540, durationMin: 120, status: "cancelled" }, // cancelled: doesn't count
    ]);
    const r = await findTimesFor(db, P, base({ who: { kind: "provider", id: dds.id }, patientId: ann.id }), { date: MON, minutes: 0 });
    expect(r.openings[0]).toMatchObject({ startMin: 540, providerId: dds.id }); // not 8:00, Ann is in the hygiene chair
  });

  it("takes length and provider from the next planned phase", async () => {
    const { db, P, dds, ann } = await setup();
    const [crown, bu] = await db
      .insert(s.procedureCodes)
      .values([
        { practiceId: P, code: "D2740", description: "Crown", abbr: "Crown", category: "restorative", defaultMinutes: 90 },
        { practiceId: P, code: "D2950", description: "Core buildup", abbr: "BU", category: "restorative", defaultMinutes: 30 },
      ])
      .returning();
    await db.insert(s.chartEntries).values([
      { practiceId: P, patientId: ann.id, procedureCodeId: crown.id, tooth: "30", status: "planned", providerId: dds.id, phase: 1 },
      { practiceId: P, patientId: ann.id, procedureCodeId: bu.id, tooth: "30", status: "planned", phase: 1 },
      { practiceId: P, patientId: ann.id, procedureCodeId: crown.id, tooth: "3", status: "planned", phase: 2 },
    ]);
    expect(await nextPhaseFor(db, P, ann.id)).toEqual({ minutes: 120, providerId: dds.id });
  });
});
