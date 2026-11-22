"use server";

import { eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { schema as s } from "@/db";
import { lookupConfirmToken } from "./lookup";

/** The patient tapped "Confirm" in their reminder. No sign-in: the unguessable link is the credential. */
export async function confirmByLink(token: string): Promise<{ ok: boolean; error?: string }> {
  const found = await lookupConfirmToken(token);
  if (!found) return { ok: false, error: "This link isn't valid." };
  if (!found.usable) return { ok: false, error: "This appointment can't be confirmed online any more. Please call the office." };
  const { db, comm, appt } = found;
  if (appt.status === "scheduled") {
    await db.update(s.appointments).set({ status: "confirmed" }).where(eq(s.appointments.id, appt.id));
  }
  if (!comm.respondedAt) {
    await db.update(s.communications).set({ respondedAt: new Date() }).where(eq(s.communications.id, comm.id));
    await db.insert(s.communications).values({
      practiceId: comm.practiceId,
      patientId: comm.patientId,
      channel: comm.channel,
      direction: "in",
      purpose: "confirmation",
      status: "logged",
      appointmentId: appt.id,
      body: "Confirmed with the reminder link",
    });
    await db.insert(s.auditEvents).values({ practiceId: comm.practiceId, userId: null, actor: "Patient (reminder link)", action: "confirm", entity: "appointment", entityId: appt.id, data: { communicationId: comm.id } });
  }
  refresh();
  return { ok: true };
}
