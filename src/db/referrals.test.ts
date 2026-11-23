import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { describe, expect, it } from "vitest";
import * as schema from "./schema";
import { createReferral, logFollowUp, markThanked, referralInfo, referralRows, setReferredBy, sourcesReport, updateReferralStatus } from "./referrals";

const s = schema;
const TODAY = "2026-11-23";

async function setup() {
  const db = drizzle(new PGlite(), { schema });
  await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  const [practice] = await db.insert(s.practices).values({ name: "Smile Dental", timezone: "America/New_York" }).returning();
  const P = practice.id;
  const [ann, ben, cara, dan] = await db
    .insert(s.patients)
    .values([
      { practiceId: P, chartNo: "1", firstName: "Ann", lastName: "Lopez", createdAt: new Date("2025-03-01T15:00:00Z") },
      { practiceId: P, chartNo: "2", firstName: "Ben", lastName: "Ortiz", createdAt: new Date("2026-11-02T15:00:00Z") },
      { practiceId: P, chartNo: "3", firstName: "Cara", lastName: "Diaz", createdAt: new Date("2026-11-10T15:00:00Z") },
      { practiceId: P, chartNo: "4", firstName: "Dan", lastName: "Kim", createdAt: new Date("2026-11-12T15:00:00Z") },
    ])
    .returning();
  const [endo] = await db.insert(s.referralContacts).values({ practiceId: P, name: "Dr. Priya Shah", specialty: "endodontist" }).returning();
  return { db, P, ann, ben, cara, dan, endo };
}

describe("referrals out", () => {
  it("follows a referral from sent to booked to seen, flagging it when nobody booked", async () => {
    const { db, P, ann, endo } = await setup();
    const id = await createReferral(db, P, null, { patientId: ann.id, contactId: endo.id, providerId: null, reason: "Evaluate #19 for RCT", teeth: "19", urgency: "routine", enclosures: ["Radiographs"], sentOn: "2026-11-01" }, TODAY);
    expect((await referralRows(db, P, TODAY, { view: "attention" })).map((r) => r.id)).toEqual([id]);

    await logFollowUp(db, P, id, "Left a voicemail", TODAY);
    expect(await referralRows(db, P, TODAY, { view: "attention" })).toHaveLength(0);

    await updateReferralStatus(db, P, id, { status: "scheduled", visitOn: "2026-11-30" }, TODAY);
    await updateReferralStatus(db, P, id, { status: "completed", completedOn: TODAY, report: "RCT completed, crown recommended" }, TODAY);
    const [done] = await referralRows(db, P, TODAY, { view: "done" });
    expect(done).toMatchObject({ status: "completed", report: "RCT completed, crown recommended", alert: null });
    await expect(updateReferralStatus(db, P, id, { status: "scheduled", visitOn: null }, TODAY)).rejects.toThrow("closed");
    await updateReferralStatus(db, P, id, { status: "sent" }, TODAY);
    expect((await referralRows(db, P, TODAY))[0].status).toBe("scheduled"); // reopened to where it was
  });
});

describe("referred by", () => {
  it("records the referrer, counts sources, and tracks thank-yous", async () => {
    const { db, P, ann, ben, cara, dan, endo } = await setup();
    await expect(setReferredBy(db, P, ann.id, { source: null, patientId: ann.id, contactId: null, note: null })).rejects.toThrow("themself");
    await setReferredBy(db, P, ben.id, { source: "Google / search", patientId: ann.id, contactId: null, note: "Coworker" });
    await setReferredBy(db, P, cara.id, { source: null, patientId: ann.id, contactId: null, note: null });
    await setReferredBy(db, P, dan.id, { source: null, patientId: null, contactId: endo.id, note: null });
    await db.insert(s.ledgerEntries).values({ practiceId: P, patientId: ben.id, guarantorId: ben.id, kind: "charge", amountCents: 12000, postedOn: "2026-11-05", description: "Exam" });

    const info = await referralInfo(db, P, ben.id);
    expect(info).toMatchObject({ source: "Patient", byPatientName: "Ann Lopez", note: "Coworker" });
    expect((await referralInfo(db, P, ann.id)).referred.map((r) => r.name).sort()).toEqual(["Ben Ortiz", "Cara Diaz"]);

    const rep = await sourcesReport(db, P, "2026-11-01", "2026-11-30");
    expect(rep.total).toBe(3); // Ann joined last year
    expect(rep.buckets).toEqual([
      { source: "Patient", patients: 2, productionCents: 12000 },
      { source: "Doctor", patients: 1, productionCents: 0 },
    ]);
    expect(rep.referrers[0]).toMatchObject({ kind: "patient", name: "Ann Lopez" });

    await markThanked(db, P, [ben.id, cara.id], TODAY);
    expect((await sourcesReport(db, P, "2026-11-01", "2026-11-30")).referrers[0].patients.every((p) => p.thankedOn === TODAY)).toBe(true);
    // a different referrer clears the thank-you
    await setReferredBy(db, P, cara.id, { source: null, patientId: null, contactId: endo.id, note: null });
    const [c] = await db.select().from(s.patients).where(eq(s.patients.id, cara.id));
    expect(c.referralThankedOn).toBeNull();
  });
});
