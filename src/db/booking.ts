import { createHash, randomBytes } from "node:crypto";
import { and, asc, eq, gte, inArray, lte, ne, notInArray, sql } from "drizzle-orm";
import * as s from "./schema";
import type { AnyDb } from "./recall-setup";
import { deliver } from "../jobs/reminders";
import { createPacket } from "./forms";
import { providerAvailability } from "./provider-hours";
import { cleanHours, DEFAULT_HOURS, findSlots, matchPatient, type Busy, type DaySlots } from "../lib/availability";
import { addDays, localClock, minToLabel } from "../lib/dates";
import { friendlyDate, toE164 } from "../lib/recall";

/*
 * Online booking engine. Runs without a signed-in user (the public booking
 * page) and with one (staff approving / declining), so it takes a db handle.
 */

export type Practice = typeof s.practices.$inferSelect;
export type BookingType = typeof s.bookingTypes.$inferSelect;

export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

export function slugify(name: string) {
  return (
    name
      .toLowerCase()
      .normalize("NFD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "practice"
  );
}

/** Standard visit types, office hours and a booking link the first time a practice opens booking settings. */
export async function ensureBookingDefaults(db: AnyDb, practiceId: number) {
  const [practice] = await db.select().from(s.practices).where(eq(s.practices.id, practiceId));
  if (!practice.bookingSlug) {
    let slug = slugify(practice.name);
    const [taken] = await db.select({ id: s.practices.id }).from(s.practices).where(eq(s.practices.bookingSlug, slug));
    if (taken) slug = `${slug}-${practiceId}`;
    await db.update(s.practices).set({ bookingSlug: slug }).where(eq(s.practices.id, practiceId));
  }
  const [loc] = await db.select().from(s.locations).where(eq(s.locations.practiceId, practiceId)).orderBy(asc(s.locations.id)).limit(1);
  if (loc && !loc.hours) await db.update(s.locations).set({ hours: DEFAULT_HOURS }).where(eq(s.locations.id, loc.id));
  const [anyType] = await db.select({ id: s.bookingTypes.id }).from(s.bookingTypes).where(eq(s.bookingTypes.practiceId, practiceId)).limit(1);
  if (anyType) return;
  const ops = await db.select().from(s.operatories).where(and(eq(s.operatories.practiceId, practiceId), eq(s.operatories.active, true)));
  const hygOps = ops.filter((o) => /hyg/i.test(o.name)).map((o) => o.id);
  const drOps = ops.filter((o) => !/hyg/i.test(o.name)).map((o) => o.id);
  const [cleaning] = await db.select().from(s.recallTypes).where(and(eq(s.recallTypes.practiceId, practiceId), eq(s.recallTypes.name, "Cleaning & exam")));
  await db.insert(s.bookingTypes).values([
    { practiceId, name: "Cleaning & checkup", description: "Routine cleaning and exam for current patients.", minutes: 60, audience: "existing", providerKind: "hygienist", operatoryIds: hygOps, recallTypeId: cleaning?.id ?? null, reason: "Recall: exam, prophy (online)", sort: 1 },
    { practiceId, name: "New patient visit", description: "Exam, x-rays and cleaning. About 90 minutes.", minutes: 90, audience: "new", providerKind: "hygienist", operatoryIds: hygOps, reason: "New patient: comp exam, FMX, prophy (online)", sort: 2 },
    { practiceId, name: "Toothache or broken tooth", description: "A problem-focused visit with a dentist.", minutes: 30, audience: "both", providerKind: "dentist", operatoryIds: drOps, reason: "Limited exam (online)", sort: 3 },
    { practiceId, name: "Consultation", description: "Talk through treatment options with a dentist.", minutes: 30, audience: "both", providerKind: "dentist", operatoryIds: drOps, reason: "Consult (online)", sort: 4 },
  ]);
}

export async function practiceBySlug(db: AnyDb, slug: string) {
  if (!/^[a-z0-9-]{1,60}$/.test(slug)) return null;
  const [p] = await db.select().from(s.practices).where(eq(s.practices.bookingSlug, slug));
  return p && p.bookingEnabled ? p : null;
}

export async function activeBookingTypes(db: AnyDb, practiceId: number) {
  return db.select().from(s.bookingTypes).where(and(eq(s.bookingTypes.practiceId, practiceId), eq(s.bookingTypes.active, true))).orderBy(asc(s.bookingTypes.sort), asc(s.bookingTypes.id));
}

/** Which chairs and providers a visit type may use. */
async function resources(db: AnyDb, practiceId: number, type: BookingType) {
  const ops = await db.select({ id: s.operatories.id }).from(s.operatories).where(and(eq(s.operatories.practiceId, practiceId), eq(s.operatories.active, true))).orderBy(asc(s.operatories.sort));
  const provs = await db.select().from(s.providers).where(and(eq(s.providers.practiceId, practiceId), eq(s.providers.active, true))).orderBy(asc(s.providers.id));
  const opIds = type.operatoryIds.length ? ops.map((o) => o.id).filter((o) => type.operatoryIds.includes(o)) : ops.map((o) => o.id);
  const ofKind = provs.filter((p) => (type.providerKind === "any" ? p.kind !== "assistant" : p.kind === type.providerKind));
  const provIds = type.providerIds.length ? ofKind.map((p) => p.id).filter((p) => type.providerIds.includes(p)) : ofKind.map((p) => p.id);
  return { opIds, provIds, provs };
}

async function busyBetween(db: AnyDb, practiceId: number, from: string, to: string): Promise<Busy[]> {
  return db
    .select({ operatoryId: s.appointments.operatoryId, providerId: s.appointments.providerId, date: s.appointments.date, startMin: s.appointments.startMin, durationMin: s.appointments.durationMin })
    .from(s.appointments)
    .where(and(eq(s.appointments.practiceId, practiceId), gte(s.appointments.date, from), lte(s.appointments.date, to), notInArray(s.appointments.status, ["cancelled", "broken"])));
}

/** The earliest bookable moment, as the practice's local date + minutes. */
function earliestFor(practice: Practice, now: Date) {
  const { date, minutes } = localClock(now, practice.timezone);
  const total = minutes + practice.bookingLeadHours * 60;
  return { date: addDays(date, Math.floor(total / 1440)), minutes: total % 1440, today: date };
}

export async function availableSlots(db: AnyDb, practice: Practice, type: BookingType, fromDate: string, days: number, now = new Date()): Promise<DaySlots[]> {
  const [loc] = await db.select().from(s.locations).where(eq(s.locations.practiceId, practice.id)).orderBy(asc(s.locations.id)).limit(1);
  if (!loc) return [];
  const e = earliestFor(practice, now);
  const last = addDays(e.today, practice.bookingHorizonDays);
  const start = fromDate < e.today ? e.today : fromDate;
  const n = Math.max(0, Math.min(days, Math.round((Date.parse(last) - Date.parse(start)) / 86_400_000) + 1));
  if (!n) return [];
  const { opIds, provIds } = await resources(db, practice.id, type);
  const busy = await busyBetween(db, practice.id, start, addDays(start, n));
  // providers only offered while they work: their own hours (or the office's) minus time off
  const providers = await providerAvailability(db, practice.id, start, addDays(start, n));
  return findSlots({ fromDate: start, days: n, hours: cleanHours(loc.hours ?? DEFAULT_HOURS), closedDates: loc.closedDates, step: 30, durationMin: type.minutes, operatoryIds: opIds, providerIds: provIds, busy, earliest: e, providers });
}

export type BookingInput = {
  bookingTypeId: number;
  date: string;
  startMin: number;
  saidNewPatient: boolean;
  firstName: string;
  lastName: string;
  birthDate: string;
  phone: string | null;
  email: string | null;
  textOk: boolean;
  notes: string | null;
  insuranceCarrier: string | null;
  insuranceMemberId: string | null;
};

export class BookingError extends Error {}

function providerName(p: { kind: string; firstName: string; lastName: string } | undefined) {
  if (!p) return "our team";
  return p.kind === "dentist" ? `Dr. ${p.lastName}` : `${p.firstName} ${p.lastName}`;
}

/** Send the patient a text (if they agreed) or email about their booking. Best effort: failures are logged, not thrown. */
async function notify(db: AnyDb, practice: Practice, booking: { patientId: number; appointmentId: number; phone: string | null; email: string | null; textOk: boolean; firstName: string }, kind: "booked" | "requested" | "approved" | "declined" | "cancelled", vars: { when: string; link: string; formsLink?: string | null }) {
  const sms = booking.textOk ? toE164(booking.phone) : null;
  const to = sms ?? booking.email;
  if (!to) return;
  const intro = `Hi ${booking.firstName}, ${practice.name} here.`;
  const phone = practice.phone ? ` Questions? Call ${practice.phone}.` : "";
  const text = {
    booked: `${intro} You're booked for ${vars.when}. To cancel or see details: ${vars.link}${vars.formsLink ? ` Please fill in your new-patient forms before you come: ${vars.formsLink}` : ""}`,
    requested: `${intro} We got your request for ${vars.when} and will confirm it shortly.${vars.formsLink ? ` Meanwhile, please fill in your forms: ${vars.formsLink}` : ""}${phone}`,
    approved: `${intro} Your visit on ${vars.when} is confirmed.${phone}`,
    declined: `${intro} Sorry, we couldn't book ${vars.when}.${phone || " Please call the office to find another time."}`,
    cancelled: `${intro} Your visit on ${vars.when} is cancelled.${phone}`,
  }[kind];
  const subject = { booked: "You're booked", requested: "We got your appointment request", approved: "Your appointment is confirmed", declined: "About your appointment request", cancelled: "Your appointment is cancelled" }[kind];
  await deliver(
    db,
    { practiceId: practice.id, patientId: booking.patientId, purpose: "confirmation", appointmentId: booking.appointmentId },
    sms ? { channel: "sms", to: sms, body: text } : { channel: "email", to: booking.email!, subject: `${subject} — ${practice.name}`, body: text },
  );
}

/**
 * Book from the public page. In one transaction: re-check that the time is
 * still open (and within hours / lead time), find or create the patient,
 * create the appointment (pending if the practice approves requests), and
 * record the booking. Then message the patient.
 */
export async function createOnlineBooking(db: AnyDb, practice: Practice, input: BookingInput, opts: { now?: Date; baseUrl: string; ip?: string | null }) {
  const now = opts.now ?? new Date();
  const [type] = await db.select().from(s.bookingTypes).where(and(eq(s.bookingTypes.practiceId, practice.id), eq(s.bookingTypes.id, input.bookingTypeId), eq(s.bookingTypes.active, true)));
  if (!type) throw new BookingError("That visit type isn't available online any more");
  if (type.audience === "new" && !input.saidNewPatient) throw new BookingError(`"${type.name}" is for new patients`);
  if (type.audience === "existing" && input.saidNewPatient) throw new BookingError(`"${type.name}" is for current patients — new patients, please choose a new patient visit`);
  const token = randomBytes(18).toString("base64url");
  const today = localClock(now, practice.timezone).date;

  const result = await db.transaction(async (tx) => {
    // the time must still be on offer, with a chair and provider free
    const fresh = await availableSlots(tx, practice, type, input.date, 1, now);
    const slot = fresh[0]?.date === input.date ? fresh[0].slots.find((x) => x.startMin === input.startMin) : undefined;
    if (!slot) throw new BookingError("Sorry, that time was just taken. Please pick another.");

    const cands = await tx
      .select({ id: s.patients.id, firstName: s.patients.firstName, lastName: s.patients.lastName, preferredName: s.patients.preferredName, birthDate: s.patients.birthDate, phone: s.patients.phone, email: s.patients.email })
      .from(s.patients)
      .where(and(eq(s.patients.practiceId, practice.id), eq(s.patients.birthDate, input.birthDate), ne(s.patients.status, "deceased")));
    const m = matchPatient(cands, input);
    let patientId: number;
    let match: (typeof s.onlineBookings.$inferInsert)["match"];
    let needsReview = false;
    if (m.kind === "one") {
      patientId = m.id;
      match = input.saidNewPatient ? "returning" : "existing";
      needsReview = input.saidNewPatient; // said new, but we have a chart: check before the visit
      // a future online booking for the same person and visit type is almost always a double-click or a duplicate
      const [dup] = await tx
        .select({ id: s.appointments.id })
        .from(s.appointments)
        .innerJoin(s.onlineBookings, eq(s.onlineBookings.appointmentId, s.appointments.id))
        .where(and(eq(s.appointments.patientId, patientId), gte(s.appointments.date, today), inArray(s.appointments.status, ["scheduled", "confirmed"]), eq(s.onlineBookings.bookingTypeId, type.id)));
      if (dup) throw new BookingError("You already have this visit booked. To change it, use the link in your confirmation or call the office.");
    } else {
      const [{ next }] = await tx
        .select({ next: sql<string>`(coalesce(max(nullif(regexp_replace(${s.patients.chartNo}, '\\D', '', 'g'), '')::int), 1000) + 1)::text` })
        .from(s.patients)
        .where(eq(s.patients.practiceId, practice.id));
      const [p] = await tx
        .insert(s.patients)
        .values({
          practiceId: practice.id,
          chartNo: next,
          firstName: input.firstName,
          lastName: input.lastName,
          birthDate: input.birthDate,
          phone: input.phone,
          email: input.email,
          textOk: input.textOk,
          emailOk: true,
          referralSource: "Online booking",
          notes: `Booked online ${today}. Details as typed by the patient — please verify at check-in.${m.kind === "many" ? ` Possible duplicate of patients ${m.ids.join(", ")}.` : ""}`,
        })
        .returning({ id: s.patients.id });
      await tx.update(s.patients).set({ guarantorId: p.id }).where(eq(s.patients.id, p.id));
      patientId = p.id;
      match = m.kind === "many" ? "ambiguous" : input.saidNewPatient ? "created" : "unmatched";
      needsReview = m.kind === "many" || !input.saidNewPatient;
    }

    const pending = !practice.bookingAutoConfirm;
    const [appt] = await tx
      .insert(s.appointments)
      .values({
        practiceId: practice.id,
        patientId,
        operatoryId: slot.operatoryId,
        providerId: slot.providerId,
        date: input.date,
        startMin: input.startMin,
        durationMin: type.minutes,
        status: "scheduled",
        reason: type.reason ?? `${type.name} (online)`,
        note: input.notes,
        recallTypeId: type.recallTypeId,
        source: "online",
        pendingApproval: pending,
      })
      .returning({ id: s.appointments.id });
    const [b] = await tx
      .insert(s.onlineBookings)
      .values({
        practiceId: practice.id,
        bookingTypeId: type.id,
        appointmentId: appt.id,
        patientId,
        status: pending ? "pending" : "booked",
        needsReview,
        match,
        saidNewPatient: input.saidNewPatient,
        firstName: input.firstName,
        lastName: input.lastName,
        birthDate: input.birthDate,
        phone: input.phone,
        email: input.email,
        textOk: input.textOk,
        notes: input.notes,
        insuranceCarrier: input.insuranceCarrier,
        insuranceMemberId: input.insuranceMemberId,
        tokenHash: hashToken(token),
        ip: opts.ip ?? null,
      })
      .returning({ id: s.onlineBookings.id });
    await tx.insert(s.auditEvents).values({ practiceId: practice.id, userId: null, actor: "Online booking", action: pending ? "request" : "book", entity: "appointment", entityId: appt.id, data: { bookingId: b.id, patientId, match, type: type.name } });
    return { bookingId: b.id, appointmentId: appt.id, patientId, pending, providerId: slot.providerId, newChart: m.kind !== "one" };
  });

  const [prov] = await db.select().from(s.providers).where(eq(s.providers.id, result.providerId));
  const when = `${friendlyDate(input.date)} at ${minToLabel(input.startMin)}`;
  const link = `${opts.baseUrl.replace(/\/$/, "")}/book/${practice.bookingSlug}/manage/${token}`;
  // new to the practice (a chart was just created): send their intake forms with the confirmation
  let formsLink: string | null = null;
  if (practice.formsWithBooking && result.newChart) {
    const packet = await createPacket(db, practice.id, { patientId: result.patientId, via: "booking", appointmentId: result.appointmentId, createdBy: null }).catch(() => null);
    if (packet) formsLink = `${opts.baseUrl.replace(/\/$/, "")}${packet.path}`;
  }
  await notify(db, practice, { ...input, patientId: result.patientId, appointmentId: result.appointmentId }, result.pending ? "requested" : "booked", { when, link, formsLink }).catch(() => {});
  return { ...result, token, when, provider: providerName(prov), typeName: type.name, minutes: type.minutes, formsLink };
}

export async function bookingByToken(db: AnyDb, token: string, now = new Date()) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  const [row] = await db
    .select({ booking: s.onlineBookings, appt: s.appointments, practice: s.practices, type: s.bookingTypes, provider: s.providers })
    .from(s.onlineBookings)
    .innerJoin(s.appointments, eq(s.appointments.id, s.onlineBookings.appointmentId))
    .innerJoin(s.practices, eq(s.practices.id, s.onlineBookings.practiceId))
    .innerJoin(s.bookingTypes, eq(s.bookingTypes.id, s.onlineBookings.bookingTypeId))
    .leftJoin(s.providers, eq(s.providers.id, s.appointments.providerId))
    .where(eq(s.onlineBookings.tokenHash, hashToken(token)));
  if (!row) return null;
  const e = earliestFor(row.practice, now);
  const upcoming = row.appt.date > e.today || (row.appt.date === e.today && row.appt.startMin > localClock(now, row.practice.timezone).minutes);
  const cancellable = upcoming && !["cancelled", "broken", "complete"].includes(row.appt.status) && (row.appt.date > e.date || (row.appt.date === e.date && row.appt.startMin >= e.minutes));
  return { ...row, providerName: providerName(row.provider ?? undefined), upcoming, cancellable };
}

/** The patient cancels from their link (up to the practice's lead time before the visit). */
export async function cancelByToken(db: AnyDb, token: string, now = new Date()) {
  const found = await bookingByToken(db, token, now);
  if (!found) throw new BookingError("This link isn't valid.");
  if (!found.cancellable) throw new BookingError("This visit can't be cancelled online any more. Please call the office.");
  const { booking, appt, practice } = found;
  await db.transaction(async (tx) => {
    await tx.update(s.appointments).set({ status: "cancelled", pendingApproval: false }).where(eq(s.appointments.id, appt.id));
    await tx.update(s.onlineBookings).set({ status: "cancelled", decidedAt: new Date() }).where(eq(s.onlineBookings.id, booking.id));
    await tx.insert(s.communications).values({ practiceId: practice.id, patientId: appt.patientId, channel: booking.textOk && booking.phone ? "sms" : "email", direction: "in", purpose: "confirmation", status: "logged", appointmentId: appt.id, body: "Cancelled with the online booking link" });
    await tx.insert(s.auditEvents).values({ practiceId: practice.id, userId: null, actor: "Patient (online booking link)", action: "cancel", entity: "appointment", entityId: appt.id, data: { bookingId: booking.id } });
  });
  await notify(db, practice, { ...booking, patientId: appt.patientId, appointmentId: appt.id }, "cancelled", { when: `${friendlyDate(appt.date)} at ${minToLabel(appt.startMin)}`, link: "" }).catch(() => {});
}

/** Staff decision on a pending request (or dismissing the review flag on a booked one). */
export async function decideBooking(db: AnyDb, practiceId: number, bookingId: number, decision: "approve" | "decline" | "reviewed", user: { id: number; name: string }, opts: { reason?: string | null; baseUrl: string }) {
  const [row] = await db
    .select({ booking: s.onlineBookings, appt: s.appointments, practice: s.practices })
    .from(s.onlineBookings)
    .innerJoin(s.appointments, eq(s.appointments.id, s.onlineBookings.appointmentId))
    .innerJoin(s.practices, eq(s.practices.id, s.onlineBookings.practiceId))
    .where(and(eq(s.onlineBookings.practiceId, practiceId), eq(s.onlineBookings.id, bookingId)));
  if (!row) throw new BookingError("Booking not found");
  const { booking, appt, practice } = row;
  if (decision === "reviewed") {
    await db.update(s.onlineBookings).set({ needsReview: false }).where(eq(s.onlineBookings.id, booking.id));
    await db.insert(s.auditEvents).values({ practiceId, userId: user.id, actor: user.name, action: "review", entity: "online_booking", entityId: booking.id, data: null });
    return;
  }
  if (booking.status !== "pending") throw new BookingError(`This booking is already ${booking.status}`);
  const approve = decision === "approve";
  await db.transaction(async (tx) => {
    await tx.update(s.appointments).set(approve ? { pendingApproval: false } : { status: "cancelled", pendingApproval: false }).where(eq(s.appointments.id, appt.id));
    await tx.update(s.onlineBookings).set({ status: approve ? "booked" : "declined", decidedAt: new Date(), decidedBy: user.id, declineReason: approve ? null : (opts.reason ?? null) }).where(eq(s.onlineBookings.id, booking.id));
    await tx.insert(s.auditEvents).values({ practiceId, userId: user.id, actor: user.name, action: approve ? "approve" : "decline", entity: "online_booking", entityId: booking.id, data: { appointmentId: appt.id, reason: opts.reason ?? null } });
  });
  await notify(db, practice, { ...booking, patientId: appt.patientId, appointmentId: appt.id }, approve ? "approved" : "declined", { when: `${friendlyDate(appt.date)} at ${minToLabel(appt.startMin)}`, link: "" }).catch(() => {});
}
