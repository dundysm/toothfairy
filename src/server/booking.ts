import "server-only";
import { and, asc, desc, eq, gte, inArray, or, sql } from "drizzle-orm";
import { schema as s } from "@/db";
import { ensureBookingDefaults } from "@/db/booking";
import { DEFAULT_HOURS } from "@/lib/availability";
import type { Ctx } from "@/lib/session";

export async function bookingSettings(ctx: Ctx) {
  await ensureBookingDefaults(ctx.db, ctx.practiceId);
  const [practice] = await ctx.db.select().from(s.practices).where(eq(s.practices.id, ctx.practiceId));
  const [loc] = await ctx.db.select().from(s.locations).where(eq(s.locations.practiceId, ctx.practiceId)).orderBy(asc(s.locations.id)).limit(1);
  const [types, ops, provs, recalls] = await Promise.all([
    ctx.db.select().from(s.bookingTypes).where(eq(s.bookingTypes.practiceId, ctx.practiceId)).orderBy(asc(s.bookingTypes.sort), asc(s.bookingTypes.id)),
    ctx.db.select({ id: s.operatories.id, name: s.operatories.name }).from(s.operatories).where(and(eq(s.operatories.practiceId, ctx.practiceId), eq(s.operatories.active, true))).orderBy(asc(s.operatories.sort)),
    ctx.db.select({ id: s.providers.id, abbr: s.providers.abbr, firstName: s.providers.firstName, lastName: s.providers.lastName, kind: s.providers.kind }).from(s.providers).where(and(eq(s.providers.practiceId, ctx.practiceId), eq(s.providers.active, true))),
    ctx.db.select({ id: s.recallTypes.id, name: s.recallTypes.name }).from(s.recallTypes).where(and(eq(s.recallTypes.practiceId, ctx.practiceId), eq(s.recallTypes.active, true))),
  ]);
  return {
    settings: { enabled: practice.bookingEnabled, slug: practice.bookingSlug ?? "", autoConfirm: practice.bookingAutoConfirm, leadHours: practice.bookingLeadHours, horizonDays: practice.bookingHorizonDays, message: practice.bookingMessage ?? "" },
    hours: loc?.hours ?? DEFAULT_HOURS,
    closedDates: loc?.closedDates ?? [],
    types,
    ops,
    providers: provs.map((p) => ({ id: p.id, label: `${p.abbr} · ${p.firstName} ${p.lastName}`, kind: p.kind })),
    recallTypes: recalls,
  };
}

const bookingCols = {
  id: s.onlineBookings.id,
  status: s.onlineBookings.status,
  needsReview: s.onlineBookings.needsReview,
  match: s.onlineBookings.match,
  saidNewPatient: s.onlineBookings.saidNewPatient,
  firstName: s.onlineBookings.firstName,
  lastName: s.onlineBookings.lastName,
  birthDate: s.onlineBookings.birthDate,
  phone: s.onlineBookings.phone,
  email: s.onlineBookings.email,
  notes: s.onlineBookings.notes,
  insuranceCarrier: s.onlineBookings.insuranceCarrier,
  insuranceMemberId: s.onlineBookings.insuranceMemberId,
  createdAt: s.onlineBookings.createdAt,
  declineReason: s.onlineBookings.declineReason,
  appointmentId: s.onlineBookings.appointmentId,
  patientId: s.onlineBookings.patientId,
  typeName: s.bookingTypes.name,
};

export type BookingSummary = {
  id: number;
  status: string;
  needsReview: boolean;
  match: string;
  saidNewPatient: boolean;
  firstName: string;
  lastName: string;
  birthDate: string;
  phone: string | null;
  email: string | null;
  notes: string | null;
  insuranceCarrier: string | null;
  insuranceMemberId: string | null;
  createdAt: string;
  typeName: string;
};

const toSummary = (r: { createdAt: Date } & Omit<BookingSummary, "createdAt">): BookingSummary => ({
  id: r.id,
  status: r.status,
  needsReview: r.needsReview,
  match: r.match,
  saidNewPatient: r.saidNewPatient,
  firstName: r.firstName,
  lastName: r.lastName,
  birthDate: r.birthDate,
  phone: r.phone,
  email: r.email,
  notes: r.notes,
  insuranceCarrier: r.insuranceCarrier,
  insuranceMemberId: r.insuranceMemberId,
  createdAt: r.createdAt.toISOString(),
  typeName: r.typeName,
});

/** Online-booking details for the schedule's side panel. */
export async function bookingsForAppointments(ctx: Ctx, appointmentIds: number[]) {
  if (!appointmentIds.length) return {} as Record<number, BookingSummary>;
  const rows = await ctx.db
    .select(bookingCols)
    .from(s.onlineBookings)
    .innerJoin(s.bookingTypes, eq(s.bookingTypes.id, s.onlineBookings.bookingTypeId))
    .where(and(eq(s.onlineBookings.practiceId, ctx.practiceId), inArray(s.onlineBookings.appointmentId, appointmentIds)));
  return Object.fromEntries(rows.map((r) => [r.appointmentId!, toSummary(r)])) as Record<number, BookingSummary>;
}

/** Upcoming online bookings that need someone: requests to approve, or details to check. */
export async function bookingsToReview(ctx: Ctx) {
  const [r] = await ctx.db
    .select({ n: sql<number>`count(*)::int` })
    .from(s.onlineBookings)
    .innerJoin(s.appointments, eq(s.appointments.id, s.onlineBookings.appointmentId))
    .where(and(eq(s.onlineBookings.practiceId, ctx.practiceId), gte(s.appointments.date, ctx.today), or(eq(s.onlineBookings.status, "pending"), and(eq(s.onlineBookings.needsReview, true), eq(s.onlineBookings.status, "booked")))));
  return r.n;
}

export async function recentOnlineBookings(ctx: Ctx) {
  const rows = await ctx.db
    .select({ ...bookingCols, date: s.appointments.date, startMin: s.appointments.startMin, apptStatus: s.appointments.status })
    .from(s.onlineBookings)
    .innerJoin(s.bookingTypes, eq(s.bookingTypes.id, s.onlineBookings.bookingTypeId))
    .leftJoin(s.appointments, eq(s.appointments.id, s.onlineBookings.appointmentId))
    .where(eq(s.onlineBookings.practiceId, ctx.practiceId))
    .orderBy(desc(s.onlineBookings.createdAt))
    .limit(200);
  return rows.map((r) => ({ ...toSummary(r), patientId: r.patientId, appointmentId: r.appointmentId, date: r.date, startMin: r.startMin, apptStatus: r.apptStatus, declineReason: r.declineReason }));
}
