"use server";

import { and, eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { schema as s } from "@/db";
import { applySubmission, createPacket, FormError, sendPacketLink } from "@/db/forms";
import { FIELD_TYPES, MAPPABLE, type FormField } from "@/lib/forms";
import { audit, requirePermission } from "@/lib/session";
import { publicBaseUrl } from "@/server/recall";

/*
 * Staff side of patient forms.
 * - Sending forms and applying answers to the chart: patients.edit
 * - Editing form templates: practice.manage
 */

export type FormsResult = { ok: true; id?: number; url?: string; message?: string } | { ok: false; error: string };

function fail(e: unknown): FormsResult {
  unstable_rethrow(e);
  if (e instanceof z.ZodError) return { ok: false, error: e.issues[0].message };
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

export async function sendForms(patientId: number, templateIds: number[], channel: "sms" | "email" | "link" | "office"): Promise<FormsResult> {
  try {
    const ctx = await requirePermission("patients.edit");
    const pid = z.number().int().positive().parse(patientId);
    const [patient] = await ctx.db.select().from(s.patients).where(and(eq(s.patients.practiceId, ctx.practiceId), eq(s.patients.id, pid)));
    if (!patient) throw new Error("Patient not found");
    if (!patient.birthDate) throw new Error("Add the patient's birth date first — they use it to open their forms");
    const ids = z.array(z.number().int().positive()).min(1, "Pick at least one form").parse(templateIds);
    const packet = await createPacket(ctx.db, ctx.practiceId, { patientId: pid, templateIds: ids, via: channel, createdBy: ctx.user.id, days: channel === "office" ? 1 : 14 });
    const url = `${(await publicBaseUrl()).replace(/\/$/, "")}${packet.path}`;
    if (channel === "sms" || channel === "email") {
      const r = await sendPacketLink(ctx.db, ctx.practice, patient, url, channel);
      if (!r.ok) throw new Error(r.error ?? "Not sent");
    }
    await audit(ctx, "send", "form_packet", packet.packetId, { patientId: pid, channel, forms: ids.length });
    refresh();
    return { ok: true, id: packet.packetId, url: channel === "link" || channel === "office" ? url : undefined, message: channel === "sms" ? "Texted" : channel === "email" ? "Emailed" : undefined };
  } catch (e) {
    if (e instanceof FormError) return { ok: false, error: e.message };
    return fail(e);
  }
}

export async function cancelPacket(packetId: number): Promise<FormsResult> {
  try {
    const ctx = await requirePermission("patients.edit");
    const res = await ctx.db
      .update(s.formPackets)
      .set({ status: "cancelled" })
      .where(and(eq(s.formPackets.practiceId, ctx.practiceId), eq(s.formPackets.id, z.number().int().positive().parse(packetId)), eq(s.formPackets.status, "open")))
      .returning({ id: s.formPackets.id });
    if (!res.length) throw new Error("Only an open request can be cancelled");
    await audit(ctx, "cancel", "form_packet", packetId);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Copy the chosen answers into the chart (or just mark the form reviewed, with no fields). */
export async function applyForm(submissionId: number, fields: string[]): Promise<FormsResult> {
  try {
    const ctx = await requirePermission("patients.edit");
    const r = await applySubmission(ctx.db, ctx.practiceId, z.number().int().positive().parse(submissionId), z.array(z.string().max(40)).max(20).parse(fields), { id: ctx.user.id, name: ctx.user.name });
    refresh();
    return { ok: true, message: r.applied ? `Updated ${r.applied} item${r.applied === 1 ? "" : "s"} in the chart` : "Marked reviewed" };
  } catch (e) {
    if (e instanceof FormError) return { ok: false, error: e.message };
    return fail(e);
  }
}

const fieldInput = z.object({
  id: z.string().trim().regex(/^[a-z0-9_]{1,40}$/, "Field ids use lowercase letters, numbers and _"),
  type: z.enum(FIELD_TYPES),
  label: z.string().trim().min(1, "Every field needs a label").max(1500),
  required: z.boolean().optional(),
  help: z.string().trim().max(300).optional(),
  options: z.array(z.string().trim().min(1).max(120)).max(30).optional(),
  details: z.boolean().optional(),
  alert: z.string().trim().max(80).optional(),
  maps: z.enum(Object.keys(MAPPABLE) as [keyof typeof MAPPABLE, ...(keyof typeof MAPPABLE)[]]).optional(),
});

const templateInput = z.object({
  id: z.number().int().positive().optional(),
  name: z.string().trim().min(2, "Name the form").max(80),
  description: z.string().trim().max(300).transform((v) => v || null),
  requiresSignature: z.boolean(),
  newPatient: z.boolean(),
  active: z.boolean(),
  fields: z.array(fieldInput).min(1, "A form needs at least one question").max(120),
});

/** Save a form. Changing an existing one makes a new version; past submissions keep the questions they answered. */
export async function saveFormTemplate(input: z.input<typeof templateInput>): Promise<FormsResult> {
  try {
    const ctx = await requirePermission("practice.manage");
    const t = templateInput.parse(input);
    const ids = t.fields.map((f) => f.id);
    if (new Set(ids).size !== ids.length) throw new Error("Two fields have the same id");
    for (const f of t.fields) {
      if ((f.type === "choice" || f.type === "multi") && !(f.options ?? []).length) throw new Error(`"${f.label}" needs options`);
      if (f.alert && f.type !== "yesno") throw new Error(`Medical alerts only work on yes/no questions ("${f.label}")`);
    }
    const fields: FormField[] = t.fields.map((f) => Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined && v !== "" && !(Array.isArray(v) && !v.length) && v !== false)) as FormField);
    let id: number;
    if (t.id) {
      const [cur] = await ctx.db.select().from(s.formTemplates).where(and(eq(s.formTemplates.practiceId, ctx.practiceId), eq(s.formTemplates.id, t.id)));
      if (!cur) throw new Error("Form not found");
      const changed = JSON.stringify(cur.fields) !== JSON.stringify(fields) || cur.requiresSignature !== t.requiresSignature;
      await ctx.db
        .update(s.formTemplates)
        .set({ name: t.name, description: t.description, requiresSignature: t.requiresSignature, newPatient: t.newPatient, active: t.active, fields, version: changed ? cur.version + 1 : cur.version, updatedBy: ctx.user.id, updatedAt: new Date() })
        .where(eq(s.formTemplates.id, cur.id));
      id = cur.id;
    } else {
      const [row] = await ctx.db
        .insert(s.formTemplates)
        .values({ practiceId: ctx.practiceId, key: `custom-${Date.now().toString(36)}`, name: t.name, description: t.description, requiresSignature: t.requiresSignature, newPatient: t.newPatient, active: t.active, fields, sort: 50, updatedBy: ctx.user.id })
        .returning({ id: s.formTemplates.id });
      id = row.id;
    }
    await audit(ctx, t.id ? "update" : "create", "form_template", id, { name: t.name, fields: fields.length });
    refresh();
    return { ok: true, id };
  } catch (e) {
    return fail(e);
  }
}

export async function setFormsWithBooking(on: boolean): Promise<FormsResult> {
  try {
    const ctx = await requirePermission("practice.manage");
    await ctx.db.update(s.practices).set({ formsWithBooking: !!on }).where(eq(s.practices.id, ctx.practiceId));
    await audit(ctx, "update", "forms_settings", ctx.practiceId, { formsWithBooking: !!on });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
