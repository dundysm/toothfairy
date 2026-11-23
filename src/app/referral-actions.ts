"use server";

import { and, eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { schema as s } from "@/db";
import { createReferral, logFollowUp, markThanked, setReferredBy, updateReferralStatus } from "@/db/referrals";
import { npiValid } from "@/lib/claim-check";
import { isISODate } from "@/lib/dates";
import { REFERRAL_ENCLOSURES, REFERRAL_SOURCES, SPECIALTIES } from "@/lib/referrals";
import { audit, requirePermission } from "@/lib/session";

export type ReferralResult = { ok: true; id?: number } | { ok: false; error: string };

function fail(e: unknown): ReferralResult {
  unstable_rethrow(e);
  if (e instanceof z.ZodError) return { ok: false, error: e.issues[0].message };
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

const id = z.number().int().positive();
const day = z.string().refine(isISODate, "Pick a date");
const optText = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);

// ---------------------------------------------------------------- directory

const contactInput = z.object({
  name: z.string().trim().min(1, "Give a name, e.g. Dr. Priya Shah").max(120),
  practiceName: optText(120),
  specialty: z.enum(Object.keys(SPECIALTIES) as [keyof typeof SPECIALTIES, ...(keyof typeof SPECIALTIES)[]]),
  phone: optText(40),
  fax: optText(40),
  email: z.union([z.literal(""), z.email("That email doesn't look right")]).nullish().transform((v) => v || null),
  address: optText(300),
  npi: optText(10).refine((n) => !n || npiValid(n), "That isn't a valid NPI (check the digits)"),
  notes: optText(1000),
  active: z.boolean(),
});

export async function saveContact(contactId: number | null, input: z.input<typeof contactInput>): Promise<ReferralResult> {
  try {
    const ctx = await requirePermission("patients.edit");
    const v = contactInput.parse(input);
    if (contactId) {
      const [row] = await ctx.db.update(s.referralContacts).set(v).where(and(eq(s.referralContacts.practiceId, ctx.practiceId), eq(s.referralContacts.id, id.parse(contactId)))).returning({ id: s.referralContacts.id });
      if (!row) throw new Error("Not found");
      await audit(ctx, "update", "referral_contact", row.id, v);
      refresh();
      return { ok: true, id: row.id };
    }
    const [row] = await ctx.db.insert(s.referralContacts).values({ ...v, practiceId: ctx.practiceId }).returning({ id: s.referralContacts.id });
    await audit(ctx, "create", "referral_contact", row.id, v);
    refresh();
    return { ok: true, id: row.id };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- referrals out

const referralInput = z.object({
  patientId: id,
  contactId: id,
  providerId: id.nullable(),
  reason: z.string().trim().min(1, "Say what the patient is being referred for").max(500),
  teeth: optText(80),
  urgency: z.enum(["routine", "soon", "urgent"]),
  enclosures: z.array(z.enum(REFERRAL_ENCLOSURES)).max(REFERRAL_ENCLOSURES.length),
  sentOn: day,
});

export async function newReferral(input: z.input<typeof referralInput>): Promise<ReferralResult> {
  try {
    const ctx = await requirePermission("patients.edit");
    const v = referralInput.parse(input);
    const rid = await createReferral(ctx.db, ctx.practiceId, ctx.user.id, v, ctx.today);
    await audit(ctx, "create", "referral", rid, { patientId: v.patientId, contactId: v.contactId, urgency: v.urgency });
    refresh();
    return { ok: true, id: rid };
  } catch (e) {
    return fail(e);
  }
}

const statusInput = z.discriminatedUnion("status", [
  z.object({ status: z.literal("scheduled"), visitOn: day.nullable() }),
  z.object({ status: z.literal("completed"), completedOn: day, report: optText(2000) }),
  z.object({ status: z.literal("declined"), reason: z.string().trim().min(1, "Say why").max(300) }),
  z.object({ status: z.literal("sent") }),
]);

export async function setReferralStatus(referralId: number, input: z.input<typeof statusInput>): Promise<ReferralResult> {
  try {
    const ctx = await requirePermission("patients.edit");
    const v = statusInput.parse(input);
    await updateReferralStatus(ctx.db, ctx.practiceId, id.parse(referralId), v, ctx.today);
    await audit(ctx, v.status === "sent" ? "reopen" : v.status, "referral", referralId, v);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function referralFollowUp(referralId: number, note: string): Promise<ReferralResult> {
  try {
    const ctx = await requirePermission("patients.edit");
    const n = z.string().trim().min(1, "Note what happened").max(500).parse(note);
    await logFollowUp(ctx.db, ctx.practiceId, id.parse(referralId), n, ctx.today);
    await audit(ctx, "follow_up", "referral", referralId, { note: n });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- referred by

const referredByInput = z.object({
  source: z.enum(REFERRAL_SOURCES).nullable(),
  patientId: id.nullable(),
  contactId: id.nullable(),
  note: optText(300),
});

export async function saveReferredBy(patientId: number, input: z.input<typeof referredByInput>): Promise<ReferralResult> {
  try {
    const ctx = await requirePermission("patients.edit");
    const v = referredByInput.parse(input);
    await setReferredBy(ctx.db, ctx.practiceId, id.parse(patientId), v);
    await audit(ctx, "referred_by", "patient", patientId, v);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** The thank-you letter went out for these referred patients. */
export async function thankYouSent(patientIds: number[]): Promise<ReferralResult> {
  try {
    const ctx = await requirePermission("patients.edit");
    const ids = z.array(id).min(1).max(200).parse(patientIds);
    await markThanked(ctx.db, ctx.practiceId, ids, ctx.today);
    await audit(ctx, "thanked", "patient", null, { patientIds: ids });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
