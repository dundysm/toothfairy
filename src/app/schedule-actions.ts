"use server";

import { and, eq, gte, lte, notInArray } from "drizzle-orm";
import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { schema as s } from "@/db";
import { cleanHours } from "@/lib/availability";
import { isISODate } from "@/lib/dates";
import { audit, requirePermission } from "@/lib/session";

/*
 * Provider schedules. Weekly hours and usual chair: practice.manage.
 * Time off (vacation, courses): schedule.edit, so the front desk can enter it.
 */

export type ScheduleResult = { ok: true; id?: number; conflicts?: number } | { ok: false; error: string };

function fail(e: unknown): ScheduleResult {
  unstable_rethrow(e);
  if (e instanceof z.ZodError) return { ok: false, error: e.issues[0].message };
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

const interval = z.object({ start: z.number().int().min(0).max(1440), end: z.number().int().min(0).max(1440) });

export async function saveProviderHours(providerId: number, hours: Record<string, { start: number; end: number }[]> | null, defaultOperatoryId: number | null, dailyGoalCents: number | null = null): Promise<ScheduleResult> {
  try {
    const ctx = await requirePermission("practice.manage");
    const pid = z.number().int().positive().parse(providerId);
    const [prov] = await ctx.db.select({ id: s.providers.id }).from(s.providers).where(and(eq(s.providers.practiceId, ctx.practiceId), eq(s.providers.id, pid)));
    if (!prov) throw new Error("Provider not found");
    let clean: Record<string, { start: number; end: number }[]> | null = null;
    if (hours) {
      const parsed = z.record(z.string().regex(/^[0-6]$/), z.array(interval).max(4)).parse(hours);
      if (Object.values(parsed).some((l) => l.some((i) => i.end <= i.start))) throw new Error("Each block of hours must end after it starts");
      clean = cleanHours(parsed);
    }
    if (defaultOperatoryId != null) {
      const [op] = await ctx.db.select({ id: s.operatories.id }).from(s.operatories).where(and(eq(s.operatories.practiceId, ctx.practiceId), eq(s.operatories.id, defaultOperatoryId)));
      if (!op) throw new Error("Chair not found");
    }
    const goal = z.number().int().min(0).max(100_000_000).nullable().parse(dailyGoalCents);
    await ctx.db.update(s.providers).set({ hours: clean, defaultOperatoryId, dailyGoalCents: goal || null }).where(eq(s.providers.id, pid));
    await audit(ctx, "update", "provider_hours", pid, { hours: clean, defaultOperatoryId, dailyGoalCents: goal });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

const timeOffInput = z
  .object({
    providerId: z.number().int().positive(),
    startDate: z.string().refine(isISODate, "Pick the first day"),
    endDate: z.string().refine(isISODate, "Pick the last day"),
    startMin: z.number().int().min(0).max(1440).nullable(),
    endMin: z.number().int().min(0).max(1440).nullable(),
    reason: z.string().trim().max(120).transform((v) => v || null),
  })
  .refine((v) => v.endDate >= v.startDate, "The last day is before the first")
  .refine((v) => (v.startMin == null) === (v.endMin == null), "Give both a start and an end time, or neither for whole days")
  .refine((v) => v.startMin == null || (v.startDate === v.endDate && v.endMin! > v.startMin), "Part-day time off is for a single day, and must end after it starts");

export async function addTimeOff(input: z.input<typeof timeOffInput>): Promise<ScheduleResult> {
  try {
    const ctx = await requirePermission("schedule.edit");
    const v = timeOffInput.parse(input);
    const [prov] = await ctx.db.select({ id: s.providers.id }).from(s.providers).where(and(eq(s.providers.practiceId, ctx.practiceId), eq(s.providers.id, v.providerId)));
    if (!prov) throw new Error("Provider not found");
    const [row] = await ctx.db.insert(s.providerTimeOff).values({ ...v, practiceId: ctx.practiceId, createdBy: ctx.user.id }).returning({ id: s.providerTimeOff.id });
    await audit(ctx, "create", "provider_time_off", row.id, v);
    // appointments already booked with them in that time: the front desk needs to move these
    const booked = await ctx.db
      .select({ startMin: s.appointments.startMin, durationMin: s.appointments.durationMin })
      .from(s.appointments)
      .where(and(eq(s.appointments.practiceId, ctx.practiceId), eq(s.appointments.providerId, v.providerId), gte(s.appointments.date, v.startDate), lte(s.appointments.date, v.endDate), notInArray(s.appointments.status, ["cancelled", "broken", "complete"])));
    const conflicts = booked.filter((a) => v.startMin == null || (a.startMin < v.endMin! && v.startMin < a.startMin + a.durationMin)).length;
    refresh();
    return { ok: true, id: row.id, conflicts };
  } catch (e) {
    return fail(e);
  }
}

export async function removeTimeOff(id: number): Promise<ScheduleResult> {
  try {
    const ctx = await requirePermission("schedule.edit");
    const res = await ctx.db.delete(s.providerTimeOff).where(and(eq(s.providerTimeOff.practiceId, ctx.practiceId), eq(s.providerTimeOff.id, z.number().int().positive().parse(id)))).returning();
    if (!res.length) throw new Error("Not found");
    await audit(ctx, "delete", "provider_time_off", id, res[0]);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Give an appointment to another provider (e.g. their dentist is out that day). Same chair and time. */
export async function reassignAppointment(appointmentId: number, providerId: number): Promise<ScheduleResult> {
  try {
    const ctx = await requirePermission("schedule.edit");
    const aid = z.number().int().positive().parse(appointmentId);
    const pid = z.number().int().positive().parse(providerId);
    const [prov] = await ctx.db.select({ id: s.providers.id }).from(s.providers).where(and(eq(s.providers.practiceId, ctx.practiceId), eq(s.providers.id, pid), eq(s.providers.active, true)));
    if (!prov) throw new Error("Provider not found");
    const [cur] = await ctx.db.select({ providerId: s.appointments.providerId }).from(s.appointments).where(and(eq(s.appointments.practiceId, ctx.practiceId), eq(s.appointments.id, aid)));
    if (!cur) throw new Error("Appointment not found");
    await ctx.db.update(s.appointments).set({ providerId: pid }).where(eq(s.appointments.id, aid));
    await audit(ctx, "reassign", "appointment", aid, { from: cur.providerId, to: pid });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
