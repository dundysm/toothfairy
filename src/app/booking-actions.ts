"use server";

import { and, asc, eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { schema as s } from "@/db";
import { BookingError, decideBooking, slugify } from "@/db/booking";
import { cleanHours } from "@/lib/availability";
import { isISODate } from "@/lib/dates";
import { audit, requirePermission } from "@/lib/session";
import { publicBaseUrl } from "@/server/recall";

/*
 * Staff side of online booking. Settings and visit types: practice.manage.
 * Approving / declining requests: schedule.edit.
 */

export type BookingActionResult = { ok: true; id?: number } | { ok: false; error: string };

function fail(e: unknown): BookingActionResult {
  unstable_rethrow(e);
  if (e instanceof z.ZodError) return { ok: false, error: e.issues[0].message };
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

const settingsInput = z.object({
  enabled: z.boolean(),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .min(3, "The link name needs at least 3 characters")
    .max(40)
    .regex(/^[a-z0-9-]+$/, "Use letters, numbers and dashes"),
  autoConfirm: z.boolean(),
  leadHours: z.coerce.number().int().min(0).max(24 * 14),
  horizonDays: z.coerce.number().int().min(1).max(365),
  message: z.string().trim().max(400).transform((v) => v || null),
});

export async function saveBookingSettings(input: z.input<typeof settingsInput>): Promise<BookingActionResult> {
  try {
    const ctx = await requirePermission("practice.manage");
    const v = settingsInput.parse({ ...input, slug: slugify(input.slug ?? "") });
    const [taken] = await ctx.db.select({ id: s.practices.id }).from(s.practices).where(eq(s.practices.bookingSlug, v.slug));
    if (taken && taken.id !== ctx.practiceId) throw new Error("That link name is taken; pick another");
    await ctx.db
      .update(s.practices)
      .set({ bookingEnabled: v.enabled, bookingSlug: v.slug, bookingAutoConfirm: v.autoConfirm, bookingLeadHours: v.leadHours, bookingHorizonDays: v.horizonDays, bookingMessage: v.message })
      .where(eq(s.practices.id, ctx.practiceId));
    await audit(ctx, "update", "booking_settings", ctx.practiceId, v);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

const interval = z.object({ start: z.number().int().min(0).max(1440), end: z.number().int().min(0).max(1440) });

export async function saveOfficeHours(hours: Record<string, { start: number; end: number }[]>, closedDates: string[]): Promise<BookingActionResult> {
  try {
    const ctx = await requirePermission("practice.manage");
    const parsed = z.record(z.string().regex(/^[0-6]$/), z.array(interval).max(4)).parse(hours);
    if (Object.values(parsed).some((l) => l.some((i) => i.end <= i.start))) throw new Error("Each opening must end after it starts");
    const dates = [...new Set(z.array(z.string().refine(isISODate, "Bad date")).max(200).parse(closedDates))].sort();
    const [loc] = await ctx.db.select().from(s.locations).where(eq(s.locations.practiceId, ctx.practiceId)).orderBy(asc(s.locations.id)).limit(1);
    if (!loc) throw new Error("Set up the office first");
    await ctx.db.update(s.locations).set({ hours: cleanHours(parsed), closedDates: dates }).where(eq(s.locations.id, loc.id));
    await audit(ctx, "update", "office_hours", loc.id, { hours: parsed, closedDates: dates });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

const typeInput = z.object({
  id: z.number().int().positive().optional(),
  name: z.string().trim().min(2, "Name the visit").max(60),
  description: z.string().trim().max(200).transform((v) => v || null),
  minutes: z.coerce.number().int().min(10).max(240),
  audience: z.enum(["new", "existing", "both"]),
  providerKind: z.enum(["dentist", "hygienist", "any"]),
  providerIds: z.array(z.number().int().positive()).max(50),
  operatoryIds: z.array(z.number().int().positive()).max(50),
  recallTypeId: z.number().int().positive().nullable(),
  reason: z.string().trim().max(80).transform((v) => v || null),
  active: z.boolean(),
});

export async function saveBookingType(input: z.input<typeof typeInput>): Promise<BookingActionResult> {
  try {
    const ctx = await requirePermission("practice.manage");
    const t = typeInput.parse(input);
    const ops = await ctx.db.select({ id: s.operatories.id }).from(s.operatories).where(eq(s.operatories.practiceId, ctx.practiceId));
    const provs = await ctx.db.select({ id: s.providers.id }).from(s.providers).where(eq(s.providers.practiceId, ctx.practiceId));
    if (t.operatoryIds.some((o) => !ops.some((x) => x.id === o)) || t.providerIds.some((p) => !provs.some((x) => x.id === p))) throw new Error("Unknown chair or provider");
    if (t.recallTypeId) {
      const [r] = await ctx.db.select({ id: s.recallTypes.id }).from(s.recallTypes).where(and(eq(s.recallTypes.practiceId, ctx.practiceId), eq(s.recallTypes.id, t.recallTypeId)));
      if (!r) throw new Error("Unknown recall type");
    }
    const values = { name: t.name, description: t.description, minutes: t.minutes, audience: t.audience, providerKind: t.providerKind, providerIds: t.providerIds, operatoryIds: t.operatoryIds, recallTypeId: t.recallTypeId, reason: t.reason, active: t.active };
    let typeId: number;
    if (t.id) {
      const res = await ctx.db.update(s.bookingTypes).set(values).where(and(eq(s.bookingTypes.practiceId, ctx.practiceId), eq(s.bookingTypes.id, t.id))).returning({ id: s.bookingTypes.id });
      if (!res.length) throw new Error("Visit type not found");
      typeId = t.id;
    } else {
      const [row] = await ctx.db.insert(s.bookingTypes).values({ ...values, practiceId: ctx.practiceId, sort: 50 }).returning({ id: s.bookingTypes.id });
      typeId = row.id;
    }
    await audit(ctx, t.id ? "update" : "create", "booking_type", typeId, values);
    refresh();
    return { ok: true, id: typeId };
  } catch (e) {
    return fail(e);
  }
}

export async function decideOnlineBooking(bookingId: number, decision: "approve" | "decline" | "reviewed", reason?: string): Promise<BookingActionResult> {
  try {
    const ctx = await requirePermission("schedule.edit");
    await decideBooking(ctx.db, ctx.practiceId, z.number().int().positive().parse(bookingId), decision, { id: ctx.user.id, name: ctx.user.name }, { reason: reason?.trim().slice(0, 300) || null, baseUrl: await publicBaseUrl() });
    refresh();
    return { ok: true };
  } catch (e) {
    if (e instanceof BookingError) return { ok: false, error: e.message };
    return fail(e);
  }
}
