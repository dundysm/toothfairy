import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { describe, expect, it } from "vitest";
import * as schema from "./schema";
import { listRxTemplates, patientRx, rxLog, voidRx, writeRx, type RxInput } from "./rx";

const s = schema;
const TODAY = "2026-11-23";

async function setup() {
  const db = drizzle(new PGlite(), { schema });
  await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  const [practice] = await db.insert(s.practices).values({ name: "Smile Dental" }).returning();
  const P = practice.id;
  const [dds, hyg] = await db
    .insert(s.providers)
    .values([
      { practiceId: P, kind: "dentist", firstName: "Elena", lastName: "Reyes", abbr: "DDS1", dea: "BR1234563" },
      { practiceId: P, kind: "hygienist", firstName: "Jordan", lastName: "Lee", abbr: "HYG1" },
    ])
    .returning();
  const [ann] = await db.insert(s.patients).values({ practiceId: P, chartNo: "1", firstName: "Ann", lastName: "Lopez", birthDate: "1980-01-01", allergies: "Penicillin" }).returning();
  return { db, P, dds, hyg, ann };
}

const draft = (patientId: number, providerId: number, over: Partial<RxInput> = {}): RxInput => ({
  patientId, providerId, templateId: null, drug: "Ibuprofen", strength: "600 mg", form: "tablet", quantity: 20, sig: "1 tab q6h prn pain", refills: 0, schedule: null, dispenseAsWritten: false, note: null, ...over,
});

describe("prescriptions", () => {
  it("starts a practice with the common dental Rx list, once", async () => {
    const { db, P } = await setup();
    const a = await listRxTemplates(db, P);
    expect(a.length).toBeGreaterThan(10);
    expect(a.find((t) => t.drug === "Hydrocodone/Acetaminophen")?.schedule).toBe("II");
    expect((await listRxTemplates(db, P)).length).toBe(a.length);
  });

  it("asks the prescriber to accept warnings, keeps them, and refuses what's blocked", async () => {
    const { db, P, dds, hyg, ann } = await setup();
    const amox = draft(ann.id, dds.id, { drug: "Amoxicillin", strength: "500 mg", quantity: 21 });
    const first = await writeRx(db, P, null, amox, [], TODAY);
    expect("review" in first && first.review[0].text).toContain("Allergy");
    const warn = "review" in first ? first.review.map((i) => i.text) : [];
    const ok = await writeRx(db, P, null, amox, warn, TODAY);
    expect("id" in ok).toBe(true);
    const [row] = await patientRx(db, P, ann.id);
    expect(row).toMatchObject({ drug: "Amoxicillin", warnings: warn, providerName: "Elena Reyes" });

    await expect(writeRx(db, P, null, draft(ann.id, hyg.id), [], TODAY)).rejects.toThrow("isn't a dentist");
    await expect(writeRx(db, P, null, draft(ann.id, dds.id, { drug: "Hydrocodone/Acetaminophen", schedule: "II", refills: 2 }), [], TODAY)).rejects.toThrow("can't have refills");
  });

  it("voids, and the log filters controlled substances", async () => {
    const { db, P, dds, ann } = await setup();
    const a = await writeRx(db, P, null, draft(ann.id, dds.id), [], TODAY);
    await writeRx(db, P, null, draft(ann.id, dds.id, { drug: "Acetaminophen/Codeine", strength: "300 mg/30 mg", quantity: 12, schedule: "III" }), [], TODAY);
    if (!("id" in a)) throw new Error("expected id");
    await voidRx(db, P, null, a.id, "Wrong strength");
    await expect(voidRx(db, P, null, a.id, "again")).rejects.toThrow("already voided");
    // the voided ibuprofen doesn't count as a repeat
    expect("id" in (await writeRx(db, P, null, draft(ann.id, dds.id), [], TODAY))).toBe(true);
    expect((await rxLog(db, P, TODAY, TODAY)).length).toBe(3);
    expect((await rxLog(db, P, TODAY, TODAY, { controlled: true })).map((r) => r.drug)).toEqual(["Acetaminophen/Codeine"]);
  });
});
