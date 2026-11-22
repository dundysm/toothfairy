"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { getDb } from "@/db";
import { activeBookingTypes, availableSlots, BookingError, cancelByToken, createOnlineBooking, practiceBySlug } from "@/db/booking";
import { isISODate, todayISO } from "@/lib/dates";
import { publicBaseUrl } from "@/server/recall";

/*
 * Public online-booking actions: no sign-in. Everything is validated here,
 * and bookings are rate-limited per address (in memory; fine for one server).
 */

const hits = new Map<string, number[]>();
function limited(key: string, max: number, windowMs: number) {
  const now = Date.now();
  const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  list.push(now);
  hits.set(key, list);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
  return list.length > max;
}

async function clientIp() {
  const h = await headers();
  return h.get("x-forwarded-for")?.split(",")[0].trim() || h.get("x-real-ip") || "local";
}

export type SlotDay = { date: string; times: number[] };

export async function getSlots(slug: string, bookingTypeId: number, fromDate: string): Promise<{ ok: true; days: SlotDay[]; nextFrom: string | null } | { ok: false; error: string }> {
  try {
    if (limited(`slots:${await clientIp()}`, 120, 60_000)) return { ok: false, error: "Too many requests; wait a minute and try again" };
    const db = await getDb();
    const practice = await practiceBySlug(db, slug);
    if (!practice) return { ok: false, error: "Online booking isn't available" };
    const type = (await activeBookingTypes(db, practice.id)).find((t) => t.id === Number(bookingTypeId));
    if (!type) return { ok: false, error: "That visit type isn't available" };
    const from = isISODate(fromDate) ? fromDate : todayISO(practice.timezone);
    const days = await availableSlots(db, practice, type, from, 7);
    // if this week is full, say where the next opening is
    let nextFrom: string | null = null;
    if (!days.length) {
      for (let w = 1; w <= 8 && !nextFrom; w++) {
        const later = await availableSlots(db, practice, type, new Date(Date.parse(from) + w * 7 * 86_400_000).toISOString().slice(0, 10), 7);
        if (later.length) nextFrom = later[0].date;
      }
    }
    return { ok: true, days: days.map((d) => ({ date: d.date, times: d.slots.map((x) => x.startMin) })), nextFrom };
  } catch {
    return { ok: false, error: "Something went wrong loading times" };
  }
}

const phoneOk = (v: string) => v.replace(/\D/g, "").length >= 10;
const bookingInput = z
  .object({
    bookingTypeId: z.coerce.number().int().positive(),
    date: z.string().refine(isISODate),
    startMin: z.coerce.number().int().min(0).max(1439),
    saidNewPatient: z.boolean(),
    firstName: z.string().trim().min(1, "Enter your first name").max(60),
    lastName: z.string().trim().min(1, "Enter your last name").max(60),
    birthDate: z.string().refine(isISODate, "Enter your date of birth"),
    phone: z
      .string()
      .trim()
      .max(30)
      .transform((v) => v || null)
      .refine((v) => !v || phoneOk(v), "Enter a 10-digit phone number"),
    email: z
      .string()
      .trim()
      .max(120)
      .transform((v) => v || null)
      .refine((v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), "Enter a valid email"),
    textOk: z.boolean(),
    notes: z.string().trim().max(500).transform((v) => v || null),
    insuranceCarrier: z.string().trim().max(80).transform((v) => v || null),
    insuranceMemberId: z.string().trim().max(40).transform((v) => v || null),
    website: z.string().max(0, "Bot check failed").optional(), // honeypot: hidden from people
  })
  .refine((v) => v.phone || v.email, "Give us a phone number or an email so we can reach you");

export type BookResult = { ok: true; pending: boolean; when: string; typeName: string; minutes: number; provider: string; manageUrl: string; formsUrl: string | null; date: string; startMin: number } | { ok: false; error: string };

export async function submitBooking(slug: string, raw: z.input<typeof bookingInput>): Promise<BookResult> {
  try {
    const ip = await clientIp();
    if (limited(`book:${ip}`, 6, 3600_000)) return { ok: false, error: "Too many bookings from this connection. Please call the office." };
    const parsed = bookingInput.safeParse(raw);
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };
    const v = parsed.data;
    const db = await getDb();
    const practice = await practiceBySlug(db, slug);
    if (!practice) return { ok: false, error: "Online booking isn't available" };
    const today = todayISO(practice.timezone);
    if (v.birthDate >= today || v.birthDate < "1900-01-01") return { ok: false, error: "Check your date of birth" };
    const baseUrl = await publicBaseUrl();
    const r = await createOnlineBooking(db, practice, { ...v, textOk: v.textOk && !!v.phone }, { baseUrl, ip });
    return { ok: true, pending: r.pending, when: r.when, typeName: r.typeName, minutes: r.minutes, provider: r.provider, manageUrl: `/book/${slug}/manage/${r.token}`, formsUrl: r.formsLink ? new URL(r.formsLink).pathname : null, date: v.date, startMin: v.startMin };
  } catch (e) {
    if (e instanceof BookingError) return { ok: false, error: e.message };
    return { ok: false, error: "Something went wrong. Please try again or call the office." };
  }
}

export async function cancelOnlineBooking(token: string): Promise<{ ok: boolean; error?: string }> {
  try {
    if (limited(`cancel:${await clientIp()}`, 20, 3600_000)) return { ok: false, error: "Too many requests" };
    await cancelByToken(await getDb(), token);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof BookingError ? e.message : "Something went wrong. Please call the office." };
  }
}
