import "server-only";
import { eq } from "drizzle-orm";
import { getDb, schema as s } from "@/db";
import { hashToken } from "@/jobs/reminders";
import { todayISO } from "@/lib/dates";

/** Resolve a confirm-link token to its appointment. Shows only what the reminder itself said. */
export async function lookupConfirmToken(token: string) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  const db = await getDb();
  const [row] = await db
    .select({ comm: s.communications, appt: s.appointments, patient: s.patients, practice: s.practices })
    .from(s.communications)
    .innerJoin(s.appointments, eq(s.appointments.id, s.communications.appointmentId))
    .innerJoin(s.patients, eq(s.patients.id, s.communications.patientId))
    .innerJoin(s.practices, eq(s.practices.id, s.communications.practiceId))
    .where(eq(s.communications.tokenHash, hashToken(token)));
  if (!row) return null;
  const today = todayISO(row.practice.timezone);
  const usable = row.appt.date >= today && (row.appt.status === "scheduled" || row.appt.status === "confirmed");
  return { db, ...row, usable };
}
