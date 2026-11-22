import { and, asc, eq, gte, lte } from "drizzle-orm";
import * as s from "./schema";
import type { AnyDb } from "./recall-setup";
import { cleanHours, DEFAULT_HOURS, type ProviderAvail, type TimeOff } from "../lib/availability";

/**
 * Each active provider's working week (their own hours, or the office's) and
 * time off overlapping [from, to]. Used by the schedule and online booking.
 */
export async function providerAvailability(db: AnyDb, practiceId: number, from: string, to: string): Promise<Record<number, ProviderAvail>> {
  const [loc] = await db.select().from(s.locations).where(eq(s.locations.practiceId, practiceId)).orderBy(asc(s.locations.id)).limit(1);
  const office = cleanHours(loc?.hours ?? DEFAULT_HOURS);
  const closed = loc?.closedDates ?? [];
  const provs = await db.select().from(s.providers).where(and(eq(s.providers.practiceId, practiceId), eq(s.providers.active, true)));
  const offs = await timeOffBetween(db, practiceId, from, to);
  const out: Record<number, ProviderAvail> = {};
  for (const p of provs) {
    out[p.id] = {
      hours: p.hours ? cleanHours(p.hours) : office,
      // office closed days count as everyone's day off
      off: [...offs.filter((o) => o.providerId === p.id), ...closed.filter((d) => d >= from && d <= to).map((d) => ({ providerId: p.id, startDate: d, endDate: d, startMin: null, endMin: null, reason: "office closed" }))],
      defaultOperatoryId: p.defaultOperatoryId,
    };
  }
  return out;
}

export async function timeOffBetween(db: AnyDb, practiceId: number, from: string, to: string): Promise<(TimeOff & { id: number })[]> {
  return db
    .select({ id: s.providerTimeOff.id, providerId: s.providerTimeOff.providerId, startDate: s.providerTimeOff.startDate, endDate: s.providerTimeOff.endDate, startMin: s.providerTimeOff.startMin, endMin: s.providerTimeOff.endMin, reason: s.providerTimeOff.reason })
    .from(s.providerTimeOff)
    .where(and(eq(s.providerTimeOff.practiceId, practiceId), lte(s.providerTimeOff.startDate, to), gte(s.providerTimeOff.endDate, from)))
    .orderBy(asc(s.providerTimeOff.startDate));
}
