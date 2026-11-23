"use server";

import { and, eq, ne, notInArray, sql } from "drizzle-orm";
import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { schema as s } from "@/db";
import { asapFitsFor, attachToAppointment, earlierTimesFor, plannedFor, unscheduledTreatment, type PlannedItem } from "@/db/followup";
import { deliver } from "@/jobs/reminders";
import { money } from "@/lib/money";
import { FOLLOWUP_TEMPLATES, renderTemplate, resolveChannel, type TemplateVars } from "@/lib/recall";
import { benefitYear, hasUsableBenefits, usableCents } from "@/lib/treatment-followup";
import { withBenefits } from "@/server/followup";
import { formatDate, isISODate, localClock } from "@/lib/dates";
import { audit, getContext, requirePermission } from "@/lib/session";

export type FollowupResult = { ok: true; id?: number } | { ok: false; error: string };

function fail(e: unknown): FollowupResult {
  unstable_rethrow(e);
  if (e instanceof z.ZodError) return { ok: false, error: e.issues[0].message };
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

const id = z.number().int().positive();
const minute = z.number().int().min(0).max(1440);
const slotInput = z.object({ date: z.string().refine(isISODate, "Bad date"), operatoryId: id, startMin: minute });

// ---------------------------------------------------------------- ASAP

const prefsInput = z
  .object({ days: z.array(z.number().int().min(0).max(6)).max(7).optional(), fromMin: minute.nullable().optional(), toMin: minute.nullable().optional() })
  .refine((p) => p.fromMin == null || p.toMin == null || p.toMin > p.fromMin, "The latest time must be after the earliest");

/** Put a visit on (or take it off) the ASAP list, with when the patient can come. */
export async function setAsap(appointmentId: number, on: boolean, prefs: z.input<typeof prefsInput> | null, note: string | null): Promise<FollowupResult> {
  try {
    const ctx = await requirePermission("schedule.edit");
    const aid = id.parse(appointmentId);
    const p = prefs ? prefsInput.parse(prefs) : null;
    const cleanNote = z.string().trim().max(300).nullable().parse(note) || null;
    const [cur] = await ctx.db.select({ asap: s.appointments.asap, asapSince: s.appointments.asapSince }).from(s.appointments).where(and(eq(s.appointments.practiceId, ctx.practiceId), eq(s.appointments.id, aid)));
    if (!cur) throw new Error("Appointment not found");
    await ctx.db
      .update(s.appointments)
      .set(on ? { asap: true, asapSince: cur.asap && cur.asapSince ? cur.asapSince : new Date(), asapPrefs: p, asapNote: cleanNote } : { asap: false, asapSince: null, asapPrefs: null, asapNote: null })
      .where(eq(s.appointments.id, aid));
    await audit(ctx, on ? "asap_on" : "asap_off", "appointment", aid, on ? { prefs: p, note: cleanNote } : {});
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export type AsapFitView = {
  appointmentId: number;
  patientId: number;
  name: string;
  firstName: string;
  phone: string | null;
  email: string | null;
  textOk: boolean;
  emailOk: boolean;
  date: string;
  startMin: number;
  durationMin: number;
  reason: string | null;
  providerId: number;
  currentProviderAbbr: string;
  sameProvider: boolean;
  prefs: { days?: number[]; fromMin?: number | null; toMin?: number | null } | null;
  note: string | null;
  since: string | null;
};

/** Who on the ASAP list could take the free time at this chair and start. */
export async function asapFitsAt(slot: z.input<typeof slotInput>): Promise<{ opening: { date: string; operatoryId: number; start: number; end: number } | null; fits: AsapFitView[] }> {
  const ctx = await getContext();
  if (!ctx.can("schedule.view")) return { opening: null, fits: [] };
  const sl = slotInput.parse(slot);
  const r = await asapFitsFor(ctx.db, ctx.practiceId, sl, ctx.today);
  return {
    opening: r.opening,
    fits: r.fits.map((f) => ({
      appointmentId: f.candidate.id,
      patientId: f.candidate.patientId,
      name: f.candidate.name,
      firstName: f.candidate.firstName,
      phone: f.candidate.phone,
      email: f.candidate.email,
      textOk: f.candidate.textOk,
      emailOk: f.candidate.emailOk,
      date: f.candidate.date,
      startMin: f.candidate.startMin,
      durationMin: f.candidate.durationMin,
      reason: f.candidate.reason,
      providerId: f.providerId,
      currentProviderAbbr: f.candidate.providerAbbr,
      sameProvider: f.sameProvider,
      prefs: f.candidate.prefs,
      note: f.candidate.note,
      since: f.candidate.since,
    })),
  };
}

/** Earlier open times for one ASAP visit (from now, within its patient's preferences). */
export async function earlierTimes(appointmentId: number) {
  const ctx = await getContext();
  if (!ctx.can("schedule.view")) return [];
  const now = localClock(new Date(), ctx.practice.timezone);
  return earlierTimesFor(ctx.db, ctx.practiceId, id.parse(appointmentId), now, 12);
}

const moveInput = slotInput.extend({ appointmentId: id, providerId: id });

/** Move a visit into an opening (usually an ASAP patient taking an earlier time). Takes it off the ASAP list. */
export async function moveToOpening(input: z.input<typeof moveInput>): Promise<FollowupResult> {
  try {
    const ctx = await requirePermission("schedule.edit");
    const m = moveInput.parse(input);
    const [a] = await ctx.db.select().from(s.appointments).where(and(eq(s.appointments.practiceId, ctx.practiceId), eq(s.appointments.id, m.appointmentId)));
    if (!a) throw new Error("Appointment not found");
    if (!["scheduled", "confirmed"].includes(a.status)) throw new Error("Only scheduled or confirmed visits can be moved");
    const [op] = await ctx.db.select({ id: s.operatories.id }).from(s.operatories).where(and(eq(s.operatories.practiceId, ctx.practiceId), eq(s.operatories.id, m.operatoryId)));
    const [prov] = await ctx.db.select({ id: s.providers.id }).from(s.providers).where(and(eq(s.providers.practiceId, ctx.practiceId), eq(s.providers.id, m.providerId)));
    if (!op || !prov) throw new Error("Chair or provider not found");
    const end = m.startMin + a.durationMin;
    const [clash] = await ctx.db
      .select({ id: s.appointments.id, operatoryId: s.appointments.operatoryId })
      .from(s.appointments)
      .where(
        and(
          eq(s.appointments.practiceId, ctx.practiceId),
          eq(s.appointments.date, m.date),
          ne(s.appointments.id, a.id),
          notInArray(s.appointments.status, ["cancelled", "broken"]),
          sql`(${s.appointments.operatoryId} = ${m.operatoryId} or ${s.appointments.providerId} = ${m.providerId})`,
          sql`${s.appointments.startMin} < ${end}`,
          sql`${s.appointments.startMin} + ${s.appointments.durationMin} > ${m.startMin}`,
        ),
      )
      .limit(1);
    if (clash) throw new Error(clash.operatoryId === m.operatoryId ? "That chair was just booked" : "That provider is booked then");
    await ctx.db
      .update(s.appointments)
      .set({ date: m.date, operatoryId: m.operatoryId, startMin: m.startMin, providerId: m.providerId, asap: false, asapSince: null, asapPrefs: null, asapNote: null, status: "scheduled" })
      .where(eq(s.appointments.id, a.id));
    if (m.providerId !== a.providerId) {
      await ctx.db.update(s.chartEntries).set({ providerId: m.providerId }).where(and(eq(s.chartEntries.appointmentId, a.id), eq(s.chartEntries.status, "planned")));
    }
    await audit(ctx, "move_asap", "appointment", a.id, { from: { date: a.date, startMin: a.startMin, op: a.operatoryId, prov: a.providerId }, to: m });
    refresh();
    return { ok: true, id: a.id };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- planned treatment

/** A patient's planned procedures for the booking dialog. */
export async function plannedTreatment(patientId: number): Promise<PlannedItem[]> {
  const ctx = await getContext();
  if (!ctx.can("schedule.view")) return [];
  return plannedFor(ctx.db, ctx.practiceId, id.parse(patientId), ctx.today);
}

/** Put planned procedures on an existing visit, or take them off it. */
export async function setVisitTreatment(appointmentId: number, entryIds: number[]): Promise<FollowupResult> {
  try {
    const ctx = await requirePermission("schedule.edit");
    const aid = id.parse(appointmentId);
    const ids = z.array(id).max(40).parse(entryIds);
    const [a] = await ctx.db.select({ id: s.appointments.id }).from(s.appointments).where(and(eq(s.appointments.practiceId, ctx.practiceId), eq(s.appointments.id, aid)));
    if (!a) throw new Error("Appointment not found");
    // detach the planned ones not chosen, then attach the chosen
    await ctx.db
      .update(s.chartEntries)
      .set({ appointmentId: null })
      .where(and(eq(s.chartEntries.practiceId, ctx.practiceId), eq(s.chartEntries.appointmentId, aid), eq(s.chartEntries.status, "planned"), ids.length ? notInArray(s.chartEntries.id, ids) : undefined));
    const n = await attachToAppointment(ctx.db, ctx.practiceId, aid, ids, ctx.today);
    await audit(ctx, "set_treatment", "appointment", aid, { entryIds: ids });
    refresh();
    return { ok: true, id: n };
  } catch (e) {
    return fail(e);
  }
}


// ---------------------------------------------------------------- treatment follow-up: messages to many

/**
 * Send one of the treatment follow-up messages to the patients picked on the
 * list, each by text or email as they allow. The year-end message goes only
 * to patients whose insurance would still pay something this year.
 */
export async function sendTreatmentBatch(patientIds: number[], templateId: number): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  try {
    const ctx = await requirePermission("schedule.edit");
    const ids = z.array(id).min(1, "Pick at least one patient").max(300).parse(patientIds);
    const tpl = FOLLOWUP_TEMPLATES.treatment.find((t) => t.id === templateId);
    if (!tpl) throw new Error("Pick a message");
    const rows = (await withBenefits(ctx, (await unscheduledTreatment(ctx.db, ctx.practiceId, ctx.today, { plan: "all", providerId: null, minCents: 0, olderThanDays: 0, hideBooked: false })).filter((r) => ids.includes(r.patientId))));
    const needsBenefits = tpl.smsBody.includes("{benefits}");
    const renews = formatDate(benefitYear(ctx.today).renews, { month: "long", day: "numeric", year: undefined });
    let sent = 0;
    const skipped: string[] = [];
    for (const r of rows) {
      if (needsBenefits && !hasUsableBenefits(r)) {
        skipped.push(`${r.name} (no insurance benefits left to use)`);
        continue;
      }
      const ch = resolveChannel("preferred", { phone: r.phone, email: r.email, textOk: r.textOk, emailOk: r.emailOk, contactPref: null });
      if (!ch.channel) {
        skipped.push(`${r.name} (${ch.reason})`);
        continue;
      }
      const vars: TemplateVars = { first_name: r.firstName, patient: r.name, practice: ctx.practice.name, practice_phone: ctx.practice.phone ?? "the office", benefits: money(usableCents(r.benefits)), renews };
      const res = await deliver(
        ctx.db,
        { practiceId: ctx.practiceId, patientId: r.patientId, purpose: "treatment_followup", createdBy: ctx.user.id },
        ch.channel === "sms" ? { channel: "sms", to: ch.to, body: renderTemplate(tpl.smsBody, vars) } : { channel: "email", to: ch.to, subject: renderTemplate(tpl.emailSubject, vars), body: renderTemplate(tpl.emailBody, vars) },
      );
      if (res.ok) sent++;
      else skipped.push(`${r.name} (${res.error})`);
    }
    const missing = ids.length - rows.length;
    await audit(ctx, "send_batch", "treatment_followup", null, { template: tpl.name, requested: ids.length, sent, skipped: skipped.length });
    refresh();
    return { ok: true, message: `Sent ${sent}.${skipped.length ? ` Not sent: ${skipped.join("; ")}.` : ""}${missing > 0 ? ` ${missing} no longer have unbooked treatment.` : ""}` };
  } catch (e) {
    unstable_rethrow(e);
    return { ok: false, error: e instanceof z.ZodError ? e.issues[0].message : e instanceof Error ? e.message : String(e) };
  }
}
