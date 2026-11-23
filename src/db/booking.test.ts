import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { describe, expect, it } from "vitest";
import * as schema from "./schema";
import { availableSlots, bookingByToken, BookingError, cancelByToken, createOnlineBooking, decideBooking, ensureBookingDefaults } from "./booking";

const s = schema;
// Sunday 2026-11-22, 10:00 in New York (15:00 UTC)
const SUNDAY_10AM = new Date("2026-11-22T15:00:00Z");
const MONDAY = "2026-11-23";

async function setup() {
  const db = drizzle(new PGlite(), { schema });
  await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  const [practice] = await db.insert(s.practices).values({ name: "Smile Dental", timezone: "America/New_York", phone: "(555) 010-2000" }).returning();
  const [loc] = await db.insert(s.locations).values({ practiceId: practice.id, name: "Main" }).returning();
  await db.insert(s.operatories).values([
    { practiceId: practice.id, locationId: loc.id, name: "Op 1", sort: 1 },
    { practiceId: practice.id, locationId: loc.id, name: "Hyg 1", sort: 2 },
  ]);
  await db.insert(s.providers).values([
    { practiceId: practice.id, kind: "dentist", firstName: "Elena", lastName: "Reyes", abbr: "DDS1" },
    { practiceId: practice.id, kind: "hygienist", firstName: "Jordan", lastName: "Lee", abbr: "HYG1" },
  ]);
  const [user] = await db.insert(s.users).values({ practiceId: practice.id, email: "o@x.test", name: "Owner", role: "owner", passwordHash: "x" }).returning();
  await ensureBookingDefaults(db, practice.id);
  await db.update(s.practices).set({ bookingEnabled: true }).where(eq(s.practices.id, practice.id));
  const fresh = async () => (await db.select().from(s.practices).where(eq(s.practices.id, practice.id)))[0];
  const types = await db.select().from(s.bookingTypes).where(eq(s.bookingTypes.practiceId, practice.id));
  const type = (name: string) => types.find((t) => t.name === name)!;
  return { db, practice: await fresh(), fresh, type, user };
}

const person = { firstName: "Maya", lastName: "Brooks", birthDate: "1990-04-02", phone: "(555) 020-7711", email: "maya@example.com", textOk: true, notes: "Sensitive upper left", insuranceCarrier: "Delta Dental", insuranceMemberId: "DD123" };

describe("online booking", () => {
  it("sets up defaults, offers the right times, books, and won't double-book", async () => {
    const { db, practice, type } = await setup();
    expect(practice.bookingSlug).toBe("smile-dental");
    const np = type("New patient visit");
    const days = await availableSlots(db, practice, np, MONDAY, 7, SUNDAY_10AM);
    expect(days[0].date).toBe(MONDAY);
    expect(days[0].slots[0].startMin).toBe(480);
    expect(days.map((d) => d.date)).not.toContain("2026-11-28"); // Saturday

    const r = await createOnlineBooking(db, practice, { ...person, bookingTypeId: np.id, date: MONDAY, startMin: 480, saidNewPatient: true }, { now: SUNDAY_10AM, baseUrl: "http://t" });
    expect(r.pending).toBe(false);
    const [appt] = await db.select().from(s.appointments).where(eq(s.appointments.id, r.appointmentId));
    expect([appt.source, appt.durationMin, appt.status, appt.pendingApproval]).toEqual(["online", 90, "scheduled", false]);
    const [pt] = await db.select().from(s.patients).where(eq(s.patients.id, r.patientId));
    expect([pt.firstName, pt.chartNo, pt.guarantorId, pt.textOk]).toEqual(["Maya", "1001", pt.id, true]);
    const msgs = await db.select().from(s.communications).where(eq(s.communications.appointmentId, r.appointmentId));
    expect(msgs).toHaveLength(1);
    expect(msgs[0].channel).toBe("sms");
    expect(msgs[0].body).toContain("http://t/book/smile-dental/manage/");
    // a brand-new patient gets their intake forms with the confirmation
    expect(msgs[0].body).toContain("http://t/forms/");
    expect(r.formsLink?.startsWith("http://t/forms/")).toBe(true);
    const packets = await db.select().from(s.formPackets).where(eq(s.formPackets.patientId, r.patientId));
    expect(packets.map((x) => [x.sentVia, x.appointmentId])).toEqual([["booking", r.appointmentId]]);

    // the only hygiene chair and hygienist are now busy 8:00-9:30
    const after = await availableSlots(db, practice, np, MONDAY, 1, SUNDAY_10AM);
    expect(after[0].slots[0].startMin).toBe(570);
    await expect(createOnlineBooking(db, practice, { ...person, firstName: "Sam", birthDate: "1985-01-01", bookingTypeId: np.id, date: MONDAY, startMin: 510, saidNewPatient: true }, { now: SUNDAY_10AM, baseUrl: "http://t" })).rejects.toThrow(/just taken/);
    // and the same person can't book the same visit twice
    await expect(createOnlineBooking(db, practice, { ...person, bookingTypeId: np.id, date: MONDAY, startMin: 600, saidNewPatient: true }, { now: SUNDAY_10AM, baseUrl: "http://t" })).rejects.toThrow(/already have this visit/);
  });

  it("matches current patients, flags what staff should check, and respects visit audiences", async () => {
    const { db, practice, type } = await setup();
    const [rob] = await db.insert(s.patients).values({ practiceId: practice.id, chartNo: "500", firstName: "Robert", preferredName: "Rob", lastName: "Hale", birthDate: "1979-03-14" }).returning();
    const clean = type("Cleaning & checkup");
    const r = await createOnlineBooking(db, practice, { ...person, firstName: "rob", lastName: "hale", birthDate: "1979-03-14", bookingTypeId: clean.id, date: MONDAY, startMin: 540, saidNewPatient: false }, { now: SUNDAY_10AM, baseUrl: "http://t" });
    expect(r.patientId).toBe(rob.id);
    const [b] = await db.select().from(s.onlineBookings).where(eq(s.onlineBookings.id, r.bookingId));
    expect([b.match, b.needsReview]).toEqual(["existing", false]);

    // says they're a patient, but no chart matches: booked, and flagged
    const r2 = await createOnlineBooking(db, practice, { ...person, firstName: "Pat", lastName: "Unknown", birthDate: "1970-01-01", bookingTypeId: clean.id, date: MONDAY, startMin: 780, saidNewPatient: false }, { now: SUNDAY_10AM, baseUrl: "http://t" });
    const [b2] = await db.select().from(s.onlineBookings).where(eq(s.onlineBookings.id, r2.bookingId));
    expect([b2.match, b2.needsReview]).toEqual(["unmatched", true]);

    await expect(createOnlineBooking(db, practice, { ...person, bookingTypeId: clean.id, date: MONDAY, startMin: 900, saidNewPatient: true }, { now: SUNDAY_10AM, baseUrl: "http://t" })).rejects.toThrow(BookingError);
  });

  it("holds requests for approval, and lets the patient cancel by link", async () => {
    const { db, fresh, type, user } = await setup();
    await db.update(s.practices).set({ bookingAutoConfirm: false }).where(eq(s.practices.bookingSlug, "smile-dental"));
    const practice = await fresh();
    const tooth = type("Toothache or broken tooth");
    const r = await createOnlineBooking(db, practice, { ...person, bookingTypeId: tooth.id, date: MONDAY, startMin: 480, saidNewPatient: true }, { now: SUNDAY_10AM, baseUrl: "http://t" });
    expect(r.pending).toBe(true);
    let [appt] = await db.select().from(s.appointments).where(eq(s.appointments.id, r.appointmentId));
    expect(appt.pendingApproval).toBe(true);
    // a pending request still holds the time
    expect((await availableSlots(db, practice, tooth, MONDAY, 1, SUNDAY_10AM))[0].slots[0].startMin).toBe(510);

    await decideBooking(db, practice.id, r.bookingId, "approve", user, { baseUrl: "http://t" });
    [appt] = await db.select().from(s.appointments).where(eq(s.appointments.id, r.appointmentId));
    expect(appt.pendingApproval).toBe(false);
    await expect(decideBooking(db, practice.id, r.bookingId, "decline", user, { baseUrl: "http://t" })).rejects.toThrow(/already booked/);

    const found = await bookingByToken(db, r.token, SUNDAY_10AM);
    expect(found?.cancellable).toBe(true);
    await cancelByToken(db, r.token, SUNDAY_10AM);
    [appt] = await db.select().from(s.appointments).where(eq(s.appointments.id, r.appointmentId));
    expect(appt.status).toBe("cancelled");
    expect((await availableSlots(db, practice, tooth, MONDAY, 1, SUNDAY_10AM))[0].slots[0].startMin).toBe(480); // open again
    await expect(cancelByToken(db, r.token)).rejects.toThrow(/can't be cancelled/);
    expect(await bookingByToken(db, "nope-not-a-real-token-123")).toBe(null);
  });

  it("keeps the lead time: at 7 AM Monday with 4 hours' notice, the first time is 11:00", async () => {
    const { db, practice, type } = await setup();
    const days = await availableSlots(db, practice, type("Toothache or broken tooth"), MONDAY, 1, new Date("2026-11-23T12:00:00Z"));
    expect(days[0].slots[0].startMin).toBe(660);
    const closed = await db.select().from(s.locations).where(and(eq(s.locations.practiceId, practice.id)));
    expect(closed[0].hours?.["1"]).toEqual([{ start: 480, end: 720 }, { start: 780, end: 1020 }]);
  });

  it("only offers times the provider works: their own hours and time off", async () => {
    const { db, practice, type, user } = await setup();
    const np = type("Toothache or broken tooth"); // a dentist visit
    const [dds] = await db.select().from(s.providers).where(eq(s.providers.abbr, "DDS1"));
    // Dr. Reyes works mornings only on Mondays, and has Tuesday off for a course
    await db.update(s.providers).set({ hours: { "1": [{ start: 480, end: 720 }], "2": [{ start: 480, end: 1020 }], "3": [{ start: 480, end: 1020 }] } }).where(eq(s.providers.id, dds.id));
    await db.insert(s.providerTimeOff).values({ practiceId: practice.id, providerId: dds.id, startDate: "2026-11-24", endDate: "2026-11-24", reason: "CE course", createdBy: user.id });
    const days = await availableSlots(db, practice, np, MONDAY, 3, SUNDAY_10AM);
    const mon = days.find((d) => d.date === MONDAY)!;
    expect(mon.slots.every((x) => x.startMin + np.minutes <= 720)).toBe(true);
    expect(days.map((d) => d.date)).toEqual([MONDAY, "2026-11-25"]); // Tuesday is gone
    // and the submit-time re-check refuses an afternoon time
    await expect(createOnlineBooking(db, practice, { ...person, bookingTypeId: np.id, date: MONDAY, startMin: 840, saidNewPatient: true }, { now: SUNDAY_10AM, baseUrl: "http://t" })).rejects.toBeInstanceOf(BookingError);
  });
});
