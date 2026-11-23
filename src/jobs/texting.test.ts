import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { describe, expect, it } from "vitest";
import * as schema from "../db/schema";
import { conversationMessages, linkConversation, listConversations, unreadTotal } from "../db/texting";
import { deliver } from "./deliver";
import { receiveText, recordDelivery } from "./inbound";
import { sendStaffText } from "./staff-text";

const s = schema;
const TODAY = "2026-11-23"; // Monday
// Eastern standard time
const at = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00-05:00`);

async function setup() {
  const db = drizzle(new PGlite(), { schema });
  await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  const [practice] = await db
    .insert(s.practices)
    .values({ name: "Smile Dental", timezone: "America/New_York", phone: "(919) 555-0100", smsNumber: "+19195550100" })
    .returning();
  const P = practice.id;
  const [loc] = await db.insert(s.locations).values({ practiceId: P, name: "Main" }).returning(); // default hours: Mon–Fri 8–5
  const [op] = await db.insert(s.operatories).values({ practiceId: P, locationId: loc.id, name: "Op 1", sort: 1 }).returning();
  const [dds] = await db.insert(s.providers).values({ practiceId: P, kind: "dentist", firstName: "Elena", lastName: "Reyes", abbr: "DDS1" }).returning();
  const [user] = await db.insert(s.users).values({ practiceId: P, email: "fd@smile.test", name: "Front Desk", role: "front_desk", passwordHash: "x" }).returning();
  const [mom, kid, solo, nophone] = await db
    .insert(s.patients)
    .values([
      { practiceId: P, chartNo: "1", firstName: "Maria", lastName: "Lopez", phone: "(919) 555-0111", textOk: true },
      { practiceId: P, chartNo: "2", firstName: "Leo", lastName: "Lopez", textOk: true },
      { practiceId: P, chartNo: "3", firstName: "Sam", lastName: "Park", phone: "919.555.0122", textOk: false },
      { practiceId: P, chartNo: "4", firstName: "Ivy", lastName: "Chen" },
    ])
    .returning();
  await db.update(s.patients).set({ guarantorId: mom.id }).where(eq(s.patients.id, mom.id));
  await db.update(s.patients).set({ guarantorId: mom.id }).where(eq(s.patients.id, kid.id));
  await db.update(s.patients).set({ guarantorId: solo.id }).where(eq(s.patients.id, solo.id));
  const appt = async (patientId: number, date: string, startMin: number) =>
    (await db.insert(s.appointments).values({ practiceId: P, patientId, operatoryId: op.id, providerId: dds.id, date, startMin, durationMin: 60, status: "scheduled" }).returning())[0];
  const reload = async () => (await db.select().from(s.practices).where(eq(s.practices.id, P)))[0];
  const conv = async (phone: string) => (await db.select().from(s.smsConversations).where(and(eq(s.smsConversations.practiceId, P), eq(s.smsConversations.phone, phone))))[0];
  const patient = async (id: number) => (await db.select().from(s.patients).where(eq(s.patients.id, id)))[0];
  return { db, practice, P, user, mom, kid, solo, nophone, appt, reload, conv, patient };
}

const MOM = "+19195550111";

describe("two-way texting", () => {
  it("threads reminders and replies by number, and 'C' confirms the reminded visit", async () => {
    const { db, practice, P, mom, kid, appt, conv } = await setup();
    const a1 = await appt(mom.id, "2026-11-24", 9 * 60);
    const a2 = await appt(kid.id, "2026-11-24", 10 * 60);
    // the kid has no phone: reminders go to mom's number, so both join one conversation
    await deliver(db, { practiceId: P, patientId: mom.id, purpose: "appointment_reminder", appointmentId: a1.id }, { channel: "sms", to: MOM, body: "Maria, see you Tue 9:00. Reply C" }, { now: at(TODAY, "18:00") });
    await deliver(db, { practiceId: P, patientId: kid.id, purpose: "appointment_reminder", appointmentId: a2.id }, { channel: "sms", to: MOM, body: "Leo, see you Tue 10:00. Reply C" }, { now: at(TODAY, "18:00") });
    const c = await conv(MOM);
    expect(c).toMatchObject({ patientId: mom.id, status: "done", unread: 0 });

    const r = await receiveText(db, practice, { from: "(919) 555-0111", body: "C", externalId: "SM1", now: at(TODAY, "18:05") });
    expect(r).toMatchObject({ duplicate: false, kind: "confirm", confirmed: [a1.id, a2.id], autoReplied: true });
    const statuses = await db.select({ id: s.appointments.id, status: s.appointments.status }).from(s.appointments);
    expect(statuses.every((x) => x.status === "confirmed")).toBe(true);
    // a confirmation needs nobody: not unread, stays out of "Needs reply"
    expect(await conv(MOM)).toMatchObject({ unread: 0, status: "done" });
    const thread = await conversationMessages(db, P, c.id);
    expect(thread.map((m) => [m.direction, m.purpose])).toEqual([
      ["out", "appointment_reminder"],
      ["out", "appointment_reminder"],
      ["in", "confirmation"],
      ["out", "auto_reply"],
    ]);
    expect(thread.at(-1)!.body).toMatch(/^Thanks! Confirmed: Maria Tue, Nov 24 at 9:00 AM; Leo Tue, Nov 24 at 10:00 AM/);
    const reminders = await db.select().from(s.communications).where(eq(s.communications.purpose, "appointment_reminder"));
    expect(reminders.every((m) => m.respondedAt)).toBe(true);

    // the provider retries the webhook: nothing happens twice
    expect(await receiveText(db, practice, { from: MOM, body: "C", externalId: "SM1", now: at(TODAY, "18:06") })).toEqual({ duplicate: true });
  });

  it("doesn't treat 'yes' as a confirmation when it answers something else", async () => {
    const { db, practice, P, mom, user, appt, conv } = await setup();
    const a = await appt(mom.id, "2026-11-25", 9 * 60);
    await deliver(db, { practiceId: P, patientId: mom.id, purpose: "appointment_reminder", appointmentId: a.id }, { channel: "sms", to: MOM, body: "Reminder" }, { now: at(TODAY, "09:00") });
    await deliver(db, { practiceId: P, patientId: mom.id, purpose: "manual", createdBy: user.id }, { channel: "sms", to: MOM, body: "Would you like us to send your x-rays to Dr. Kim?" }, { now: at(TODAY, "09:30") });
    const r = await receiveText(db, practice, { from: MOM, body: "Yes", now: at(TODAY, "10:00") });
    expect(r).toMatchObject({ kind: "confirm", confirmed: [] });
    expect((await db.select().from(s.appointments).where(eq(s.appointments.id, a.id)))[0].status).toBe("scheduled");
    expect(await conv(MOM)).toMatchObject({ unread: 1, status: "open" }); // a person reads it

    // and a second "C" after they've already written back doesn't reach back to the old reminder
    const r2 = await receiveText(db, practice, { from: MOM, body: "C", now: at(TODAY, "10:05") });
    expect(r2).toMatchObject({ confirmed: [] });
  });

  it("STOP blocks the number and turns off consent; START undoes it", async () => {
    const { db, practice, P, mom, kid, conv, patient } = await setup();
    await deliver(db, { practiceId: P, patientId: mom.id, purpose: "recall_reminder" }, { channel: "sms", to: MOM, body: "Time for a cleaning. Reply STOP to opt out." }, { now: at(TODAY, "10:00") });
    const r = await receiveText(db, practice, { from: MOM, body: "Stop", now: at(TODAY, "10:02") });
    expect(r).toMatchObject({ kind: "stop", autoReplied: true }); // dev outbox: we send the confirmation ourselves
    const c = await conv(MOM);
    expect(c.optedOutAt).not.toBeNull();
    expect(c.optOutPatientIds.sort()).toEqual([mom.id, kid.id].sort()); // the kid is texted on mom's phone
    expect((await patient(mom.id)).textOk).toBe(false);
    expect((await patient(kid.id)).textOk).toBe(false);
    expect(c.unread).toBe(0); // nothing to answer
    const last = (await conversationMessages(db, P, c.id)).at(-1)!;
    expect(last).toMatchObject({ purpose: "auto_reply", status: "sent" });
    expect(last.body).toMatch(/unsubscribed/);

    // nothing more goes out, whoever tries
    const blocked = await deliver(db, { practiceId: P, patientId: mom.id, purpose: "manual" }, { channel: "sms", to: MOM, body: "Hello?" });
    expect(blocked).toMatchObject({ ok: false, error: expect.stringContaining("texted STOP") });
    await expect(sendStaffText(db, practice, { conversationId: c.id, body: "Hi", userId: 1, practicePhone: "x" })).rejects.toThrow(/STOP/);

    await receiveText(db, practice, { from: MOM, body: "START", now: at(TODAY, "11:00") });
    expect((await conv(MOM)).optedOutAt).toBeNull();
    expect((await patient(mom.id)).textOk).toBe(true);
    expect((await patient(kid.id)).textOk).toBe(true);
  });

  it("CANCEL opts out but goes to a person, since it may be about an appointment", async () => {
    const { db, practice, conv } = await setup();
    await receiveText(db, practice, { from: MOM, body: "CANCEL", now: at(TODAY, "10:00") });
    expect(await conv(MOM)).toMatchObject({ optOutKeyword: "CANCEL", unread: 1, status: "open" });
  });

  it("auto-replies after hours, once per 12 hours, and never during the day", async () => {
    const { db, practice, P, conv } = await setup();
    await db.update(s.practices).set({ smsAfterHoursReply: "We're closed. Emergencies: {practice_phone}" }).where(eq(s.practices.id, P));
    const p = (await db.select().from(s.practices).where(eq(s.practices.id, P)))[0];
    expect(await receiveText(db, p, { from: MOM, body: "Do you have Saturday hours?", now: at(TODAY, "10:00") })).toMatchObject({ autoReplied: false });
    expect(await receiveText(db, p, { from: MOM, body: "Also, my tooth hurts", now: at(TODAY, "21:15") })).toMatchObject({ autoReplied: true });
    expect(await receiveText(db, p, { from: MOM, body: "It's worse", now: at(TODAY, "23:30") })).toMatchObject({ autoReplied: false });
    expect(await receiveText(db, p, { from: MOM, body: "Still hurts", now: at("2026-11-28", "10:00") })).toMatchObject({ autoReplied: true }); // Saturday
    const c = await conv(MOM);
    expect(c.unread).toBe(4);
    const replies = (await conversationMessages(db, P, c.id)).filter((m) => m.purpose === "auto_reply");
    expect(replies.map((m) => m.body)).toEqual(["We're closed. Emergencies: (919) 555-0100", "We're closed. Emergencies: (919) 555-0100"]);
    // practices without an after-hours message never auto-reply
    expect(await receiveText(db, practice, { from: "+19195550199", body: "hello", now: at(TODAY, "22:00") })).toMatchObject({ autoReplied: false });
  });

  it("files texts from unknown numbers until staff say who it is", async () => {
    const { db, practice, P, solo, conv } = await setup();
    const r = await receiveText(db, practice, { from: "+19195550148", body: "Are you taking new patients?", now: at(TODAY, "10:00") });
    if (r.duplicate) throw new Error("unexpected");
    const c = await conv("+19195550148");
    expect(c.patientId).toBeNull();
    const [m] = await db.select().from(s.communications).where(eq(s.communications.id, r.messageId));
    expect(m).toMatchObject({ patientId: null, direction: "in", status: "received", fromAddress: "+19195550148", toAddress: "+19195550100" });
    expect(await unreadTotal(db, P)).toBe(1);
    expect((await listConversations(db, P, { show: "open" })).map((x) => [x.id, x.patientName, x.lastBody])).toEqual([[c.id, null, "Are you taking new patients?"]]);
    await linkConversation(db, P, c.id, solo.id);
    expect((await db.select().from(s.communications).where(eq(s.communications.id, r.messageId)))[0].patientId).toBe(solo.id);
    expect((await listConversations(db, P, { show: "all", q: "park" })).length).toBe(1);
    expect((await listConversations(db, P, { show: "all", q: "0148" })).length).toBe(1);
    expect((await listConversations(db, P, { show: "done" })).length).toBe(0);
  });

  it("lets staff reply once a number has texted, but needs consent to text first", async () => {
    const { db, practice, solo, nophone, mom, conv } = await setup();
    const now = at(TODAY, "10:00");
    await expect(sendStaffText(db, practice, { patientId: solo.id, body: "Hi Sam", userId: 1, practicePhone: "x", now })).rejects.toThrow(/hasn't agreed to texts/);
    await expect(sendStaffText(db, practice, { patientId: nophone.id, body: "Hi", userId: 1, practicePhone: "x", now })).rejects.toThrow(/No mobile number/);
    await receiveText(db, practice, { from: "919-555-0122", body: "Can you send my receipt?", now });
    const c = await conv("+19195550122");
    expect(c.patientId).toBe(solo.id);
    const r = await sendStaffText(db, practice, { conversationId: c.id, body: "Hi {first_name}, emailing it now. Questions? {practice_phone}", userId: 1, practicePhone: "(919) 555-0100", now });
    expect(r).toMatchObject({ ok: true, conversationId: c.id });
    expect((await conv("+19195550122")).unread).toBe(0); // answering reads it
    const sent = (await db.select().from(s.communications).where(eq(s.communications.id, r.id)))[0];
    expect(sent).toMatchObject({ body: "Hi Sam, emailing it now. Questions? (919) 555-0100", createdBy: 1, purpose: "manual" });
    await expect(sendStaffText(db, practice, { conversationId: c.id, body: "Your {date}", userId: 1, practicePhone: "x", now })).rejects.toThrow(/Fill in or remove \{date\}/);
    // a patient with consent can be texted first; the kid's text goes to mom's phone
    const first = await sendStaffText(db, practice, { patientId: mom.id, body: "Hi!", userId: 1, practicePhone: "x", now });
    expect(first.ok).toBe(true);
  });

  it("records delivery updates, ignoring late 'sent' after 'delivered'", async () => {
    const { db, P, mom } = await setup();
    const r = await deliver(db, { practiceId: P, patientId: mom.id, purpose: "manual" }, { channel: "sms", to: MOM, body: "Hi" });
    await db.update(s.communications).set({ externalId: "SM77" }).where(eq(s.communications.id, r.id));
    expect(await recordDelivery(db, "SM77", "delivered", null)).toBe(true);
    expect(await recordDelivery(db, "SM77", "sent", null)).toBe(true);
    expect((await db.select().from(s.communications).where(eq(s.communications.id, r.id)))[0]).toMatchObject({ status: "delivered" });
    expect(await recordDelivery(db, "nope", "delivered", null)).toBe(false);
  });

  it("keeps practices apart", async () => {
    const { db, practice, P } = await setup();
    const [other] = await db.insert(s.practices).values({ name: "Other", smsNumber: "+19195550900" }).returning();
    await db.insert(s.patients).values({ practiceId: other.id, chartNo: "1", firstName: "Other", lastName: "Person", phone: "919-555-0111" });
    await receiveText(db, practice, { from: MOM, body: "hi", now: at(TODAY, "10:00") });
    const mine = await listConversations(db, P, { show: "all" });
    expect(mine[0].patientName).toBe("Maria Lopez");
    expect(await listConversations(db, other.id, { show: "all" })).toEqual([]);
  });
});
