import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { describe, expect, it } from "vitest";
import * as schema from "./schema";
import { cancelCase, casesForAppointments, createLabCase, labCaseDetail, labCaseRows, labSpend, markReceived, markSeated, markSent, releaseEntry, remakeCase, reopenCase, seatFinishedCases } from "./lab";

const s = schema;
const TODAY = "2026-11-23"; // Monday

async function setup() {
  const db = drizzle(new PGlite(), { schema });
  await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  const [practice] = await db.insert(s.practices).values({ name: "Smile Dental", timezone: "America/New_York" }).returning();
  const P = practice.id;
  const [loc] = await db.insert(s.locations).values({ practiceId: P, name: "Main", closedDates: ["2026-11-26"] }).returning();
  const [op] = await db.insert(s.operatories).values({ practiceId: P, locationId: loc.id, name: "Op 1" }).returning();
  const [dds] = await db.insert(s.providers).values({ practiceId: P, kind: "dentist", firstName: "Elena", lastName: "Reyes", abbr: "DDS1" }).returning();
  const [crown, denture] = await db
    .insert(s.procedureCodes)
    .values([
      { practiceId: P, code: "D2740", description: "Crown - porcelain/ceramic", abbr: "Crown", category: "restorative", defaultMinutes: 90 },
      { practiceId: P, code: "D5110", description: "Complete denture - maxillary", abbr: "CD-U", category: "prosthodontics", defaultMinutes: 60 },
    ])
    .returning();
  const [ann, ben] = await db
    .insert(s.patients)
    .values([
      { practiceId: P, chartNo: "1001", firstName: "Ann", lastName: "Lopez" },
      { practiceId: P, chartNo: "1002", firstName: "Ben", lastName: "Ortiz" },
    ])
    .returning();
  const [lab] = await db.insert(s.labs).values({ practiceId: P, name: "Precision Lab", turnaroundDays: 5, turnarounds: { D5110: 10 } }).returning();
  const [e30, e31, eBen, eDenture] = await db
    .insert(s.chartEntries)
    .values([
      { practiceId: P, patientId: ann.id, procedureCodeId: crown.id, tooth: "30", status: "planned", feeCents: 120000 },
      { practiceId: P, patientId: ann.id, procedureCodeId: crown.id, tooth: "31", status: "planned", feeCents: 120000 },
      { practiceId: P, patientId: ben.id, procedureCodeId: crown.id, tooth: "3", status: "planned", feeCents: 120000 },
      { practiceId: P, patientId: ann.id, procedureCodeId: denture.id, area: "U", status: "planned", feeCents: 180000 },
    ])
    .returning();
  return { db, P, op, dds, ann, ben, lab, e30, e31, eBen, eDenture };
}

const caseFor = (x: Awaited<ReturnType<typeof setup>>, entryIds: number[], extra: Partial<Parameters<typeof createLabCase>[3]> = {}) =>
  createLabCase(x.db, x.P, null, { patientId: x.ann.id, labId: x.lab.id, providerId: x.dds.id, entryIds, description: "Crowns", ...extra }, TODAY);

describe("lab cases", () => {
  it("works out the due date from the lab's turnaround, skipping closed days", async () => {
    const x = await setup();
    const crownCase = await caseFor(x, [x.e30.id], { sentOn: TODAY });
    const dentureCase = await caseFor(x, [x.eDenture.id], { sentOn: TODAY });
    const [a] = await x.db.select().from(s.labCases).where(eq(s.labCases.id, crownCase));
    const [b] = await x.db.select().from(s.labCases).where(eq(s.labCases.id, dentureCase));
    expect(a.status).toBe("sent");
    expect(a.dueOn).toBe("2026-12-01"); // 5 working days, Thanksgiving closed
    expect(b.dueOn).toBe("2026-12-08"); // denture override: 10 working days
  });

  it("won't put a procedure on two open cases or on another patient's case", async () => {
    const x = await setup();
    const first = await caseFor(x, [x.e30.id]);
    await expect(caseFor(x, [x.e30.id, x.e31.id])).rejects.toThrow(`Already on lab case #${first}`);
    await expect(caseFor(x, [x.eBen.id])).rejects.toThrow("isn't this patient's");
    await cancelCase(x.db, x.P, null, first, "Changed plan", TODAY);
    expect(await caseFor(x, [x.e30.id])).toBeGreaterThan(first);
    // the cancelled one can't come back while its procedure is on the new case
    await expect(reopenCase(x.db, x.P, null, first)).rejects.toThrow("on case #");
  });

  it("finds the seat visit from the procedures' appointment and warns when the case won't be back", async () => {
    const x = await setup();
    const [visit] = await x.db.insert(s.appointments).values({ practiceId: x.P, patientId: x.ann.id, operatoryId: x.op.id, providerId: x.dds.id, date: "2026-11-30", startMin: 540, durationMin: 60 }).returning();
    await x.db.update(s.chartEntries).set({ appointmentId: visit.id }).where(eq(s.chartEntries.id, x.e30.id));
    const id = await caseFor(x, [x.e30.id], { sentOn: TODAY }); // due Dec 1, seat Nov 30

    const [row] = await labCaseRows(x.db, x.P, TODAY, { view: "attention" });
    expect(row.id).toBe(id);
    expect(row.seat).toMatchObject({ id: visit.id, date: "2026-11-30", explicit: false });
    expect(row.alert?.level).toBe("danger");

    const byAppt = await casesForAppointments(x.db, x.P, [visit.id], TODAY);
    expect(byAppt[visit.id]).toHaveLength(1);
    expect(byAppt[visit.id][0].alert?.level).toBe("danger");

    // moved to a later visit picked on the case: shows only there, and is fine
    const [later] = await x.db.insert(s.appointments).values({ practiceId: x.P, patientId: x.ann.id, operatoryId: x.op.id, providerId: x.dds.id, date: "2026-12-03", startMin: 540, durationMin: 60 }).returning();
    await x.db.update(s.labCases).set({ seatAppointmentId: later.id }).where(eq(s.labCases.id, id));
    const both = await casesForAppointments(x.db, x.P, [visit.id, later.id], TODAY);
    expect(both[visit.id]).toBeUndefined();
    expect(both[later.id][0].alert?.level).toBe("ok");
    expect(await labCaseRows(x.db, x.P, TODAY, { view: "attention" })).toHaveLength(0);
  });

  it("goes sent → received → seated, and a remake carries the procedures and prescription", async () => {
    const x = await setup();
    const id = await caseFor(x, [x.e30.id, x.e31.id], { shade: "A2", enclosures: ["Digital scan"] });
    await expect(markReceived(x.db, x.P, null, id, { receivedOn: TODAY }, TODAY)).rejects.toThrow("at the lab");
    const { dueOn } = await markSent(x.db, x.P, null, id, { sentOn: "2026-11-16", shipping: "UPS 1Z999" }, TODAY);
    expect(dueOn).toBe("2026-11-23");
    await markReceived(x.db, x.P, null, id, { receivedOn: TODAY, note: "Margins good", costCents: 32000, invoiceNo: "INV-77" }, TODAY);

    const remake = await remakeCase(x.db, x.P, null, id, "Shade too light", TODAY);
    const d = await labCaseDetail(x.db, x.P, remake, TODAY);
    expect(d?.c).toMatchObject({ status: "created", shade: "A2", enclosures: ["Digital scan"], remakeOfId: id, remakeReason: "Shade too light" });
    expect(d?.items.map((i) => i.tooth)).toEqual(["30", "31"]);
    const old = await labCaseDetail(x.db, x.P, id, TODAY);
    expect(old?.c.status).toBe("cancelled");
    expect(old?.remakes.map((r) => r.id)).toEqual([remake]);
    expect(old?.events.map((e) => e.kind)).toEqual(expect.arrayContaining(["created", "sent", "received", "remake"]));
    await expect(reopenCase(x.db, x.P, null, id)).rejects.toThrow("remake of this one");

    await markSent(x.db, x.P, null, remake, { sentOn: TODAY }, TODAY);
    await markReceived(x.db, x.P, null, remake, { receivedOn: TODAY }, TODAY);
    await markSeated(x.db, x.P, null, remake, TODAY, TODAY);
    expect((await labCaseRows(x.db, x.P, TODAY, { view: "done" })).map((r) => r.status).sort()).toEqual(["cancelled", "seated"]);

    const [spend] = await labSpend(x.db, x.P, "2026-11-01", "2026-11-30");
    expect(spend).toMatchObject({ cases: 2, billed: 1, costCents: 32000, remakes: 1, late: 0 });
  });

  it("doesn't take the prep visit (the day the case was written) for the seat visit", async () => {
    const x = await setup();
    const [prep] = await x.db.insert(s.appointments).values({ practiceId: x.P, patientId: x.ann.id, operatoryId: x.op.id, providerId: x.dds.id, date: TODAY, startMin: 540, durationMin: 90, status: "seated" }).returning();
    await x.db.update(s.chartEntries).set({ appointmentId: prep.id }).where(eq(s.chartEntries.id, x.e30.id));
    const id = await caseFor(x, [x.e30.id], { sentOn: TODAY });
    await x.db.update(s.labCases).set({ createdAt: new Date(TODAY + "T15:00:00Z") }).where(eq(s.labCases.id, id));
    const [row] = await labCaseRows(x.db, x.P, TODAY);
    expect(row.seat).toBeNull();
    expect(row.alert?.level).toBe("info"); // due back, no seat visit booked yet
    expect(await casesForAppointments(x.db, x.P, [prep.id], TODAY)).toEqual({});
  });

  it("seats a case that's back once all its procedures are completed, and guards deleting them", async () => {
    const x = await setup();
    const id = await caseFor(x, [x.e30.id, x.e31.id], { sentOn: "2026-11-16" });
    await expect(releaseEntry(x.db, x.P, x.e30.id)).rejects.toThrow(`lab case #${id}`);
    await markReceived(x.db, x.P, null, id, { receivedOn: TODAY }, TODAY);
    await x.db.update(s.chartEntries).set({ status: "completed" }).where(eq(s.chartEntries.id, x.e30.id));
    expect(await seatFinishedCases(x.db, x.P, null, [x.e30.id], TODAY)).toEqual([]);
    await x.db.update(s.chartEntries).set({ status: "completed" }).where(eq(s.chartEntries.id, x.e31.id));
    expect(await seatFinishedCases(x.db, x.P, null, [x.e31.id], TODAY)).toEqual([id]);
    const d = await labCaseDetail(x.db, x.P, id, TODAY);
    expect(d?.c).toMatchObject({ status: "seated", seatedOn: TODAY });
    // a seated case lets go of its procedures
    await releaseEntry(x.db, x.P, x.e30.id);
    expect((await labCaseDetail(x.db, x.P, id, TODAY))?.items.map((i) => i.tooth)).toEqual(["31"]);
  });
});
