"use server";

import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { schema as s } from "@/db";
import { findTimesFor, nextPhaseFor } from "@/db/find-time";
import { minutesFor } from "@/lib/asap";
import { isISODate, localClock } from "@/lib/dates";
import { TIME_WINDOWS } from "@/lib/find-time";
import type { Opening } from "@/lib/find-time";
import { getContext } from "@/lib/session";

const id = z.number().int().positive();
const input = z.object({
  durationMin: z.number().int().min(5, "At least 5 minutes").max(480, "At most 8 hours"),
  who: z.discriminatedUnion("kind", [z.object({ kind: z.literal("provider"), id }), z.object({ kind: z.literal("dentist") }), z.object({ kind: z.literal("hygienist") }), z.object({ kind: z.literal("any") })]),
  operatoryId: id.nullable(),
  weekdays: z.array(z.number().int().min(0).max(6)).max(7),
  window: z.enum(Object.keys(TIME_WINDOWS) as [string, ...string[]]),
  fromDate: z.string().refine(isISODate, "Pick a date"),
  patientId: id.nullable(),
  preferProviderId: id.nullable(),
});

/** Open times for a visit, soonest first: a few per day over the next days that have any. */
export async function findTimes(q: z.input<typeof input>): Promise<{ ok: true; openings: Opening[]; searchedTo: string } | { ok: false; error: string }> {
  const ctx = await getContext();
  if (!ctx.can("schedule.view")) return { ok: false, error: "Your role can't see the schedule" };
  const v = input.safeParse(q);
  if (!v.success) return { ok: false, error: v.error.issues[0].message };
  const now = localClock(new Date(), ctx.practice.timezone);
  const r = await findTimesFor(ctx.db, ctx.practiceId, { ...v.data, window: v.data.window as keyof typeof TIME_WINDOWS }, now);
  return { ok: true, ...r };
}

/** The patient's next planned phase (length rounded up to the slot size) and their dentist, to fill in the search. */
export async function nextPhase(patientId: number): Promise<{ minutes: number; providerId: number | null } | null> {
  const ctx = await getContext();
  if (!ctx.can("schedule.view")) return null;
  const pid = id.parse(patientId);
  const r = await nextPhaseFor(ctx.db, ctx.practiceId, pid);
  if (!r) return null;
  const [loc] = await ctx.db.select({ slotMin: s.locations.slotMin }).from(s.locations).where(eq(s.locations.practiceId, ctx.practiceId)).limit(1);
  const [p] = await ctx.db.select({ primary: s.patients.primaryProviderId }).from(s.patients).where(and(eq(s.patients.practiceId, ctx.practiceId), eq(s.patients.id, pid)));
  return { minutes: minutesFor([r.minutes], loc?.slotMin ?? 10), providerId: r.providerId ?? p?.primary ?? null };
}
