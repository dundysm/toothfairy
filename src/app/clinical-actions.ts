"use server";

import { createHash } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { schema as s } from "@/db";
import { isISODate } from "@/lib/dates";
import { emptyChart, sanitizeChart } from "@/lib/perio";
import { audit, requirePermission, type Ctx } from "@/lib/session";
import { missingTeeth } from "@/server/clinical";

/*
 * Clinical record: perio exams and progress notes.
 * - Perio exams are editable until finalized, then read-only.
 * - Notes are drafts until signed; a signed note never changes. Corrections
 *   are addenda, which are signed too.
 */

export type ClinicalResult = { ok: true; id?: number } | { ok: false; error: string };

const id = z.coerce.number().int().positive();
const isoDate = z.string().refine(isISODate, "Enter a valid date");

function fail(e: unknown): ClinicalResult {
  unstable_rethrow(e);
  if (e instanceof z.ZodError) return { ok: false, error: e.issues[0].message };
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

async function ownPatient(ctx: Ctx, patientId: number) {
  const [p] = await ctx.db.select().from(s.patients).where(and(eq(s.patients.practiceId, ctx.practiceId), eq(s.patients.id, patientId)));
  if (!p) throw new Error("Patient not found");
  return p;
}

async function ownProvider(ctx: Ctx, providerId: number | null) {
  if (providerId == null) return null;
  const [p] = await ctx.db.select({ id: s.providers.id }).from(s.providers).where(and(eq(s.providers.practiceId, ctx.practiceId), eq(s.providers.id, providerId)));
  if (!p) throw new Error("Provider not found");
  return p.id;
}

// ---------------------------------------------------------------- perio

/** Start a new exam. Missing teeth and implants carry over from the last exam (or the chart, for a first exam). */
export async function createPerioExam(patientId: number): Promise<ClinicalResult> {
  try {
    const ctx = await requirePermission("chart.edit");
    const patient = await ownPatient(ctx, id.parse(patientId));
    const [prev] = await ctx.db
      .select()
      .from(s.perioExams)
      .where(and(eq(s.perioExams.practiceId, ctx.practiceId), eq(s.perioExams.patientId, patient.id)))
      .orderBy(desc(s.perioExams.examDate), desc(s.perioExams.id))
      .limit(1);
    const teeth = prev
      ? emptyChart(
          Object.entries(prev.teeth).filter(([, t]) => t.missing).map(([k]) => k),
          Object.entries(prev.teeth).filter(([, t]) => t.implant).map(([k]) => k),
        )
      : emptyChart(await missingTeeth(ctx, patient.id));
    const providerId = ctx.user.providerId ?? patient.primaryProviderId ?? null;
    const [row] = await ctx.db
      .insert(s.perioExams)
      .values({ practiceId: ctx.practiceId, patientId: patient.id, examDate: ctx.today, providerId, teeth, createdBy: ctx.user.id })
      .returning({ id: s.perioExams.id });
    await audit(ctx, "create", "perio_exam", row.id, { patientId: patient.id });
    refresh();
    return { ok: true, id: row.id };
  } catch (e) {
    return fail(e);
  }
}

const examMeta = z.object({
  examDate: isoDate,
  providerId: z.coerce.number().int().positive().nullable(),
  notes: z.string().trim().max(4000).nullable(),
  stage: z.enum(["", "Stage I", "Stage II", "Stage III", "Stage IV", "Gingivitis", "Health"]).transform((v) => v || null),
  grade: z.enum(["", "Grade A", "Grade B", "Grade C"]).transform((v) => v || null),
});

async function openExam(ctx: Ctx, examId: number) {
  const [exam] = await ctx.db.select().from(s.perioExams).where(and(eq(s.perioExams.practiceId, ctx.practiceId), eq(s.perioExams.id, examId)));
  if (!exam) throw new Error("Exam not found");
  if (exam.finalizedAt) throw new Error("This exam is finalized and can't be changed. Start a new exam instead.");
  return exam;
}

/** Autosave target: the whole chart plus exam details. Not audited per keystroke — finalize is. */
export async function savePerioExam(examId: number, teeth: unknown, meta: { examDate: string; providerId: number | null; notes: string | null; stage: string; grade: string }): Promise<ClinicalResult> {
  try {
    const ctx = await requirePermission("chart.edit");
    const exam = await openExam(ctx, id.parse(examId));
    const m = examMeta.parse(meta);
    if (m.examDate > ctx.today) throw new Error("Exam date can't be in the future");
    const clean = sanitizeChart(teeth);
    await ctx.db
      .update(s.perioExams)
      .set({ teeth: clean, examDate: m.examDate, providerId: await ownProvider(ctx, m.providerId), notes: m.notes || null, stage: m.stage, grade: m.grade, updatedAt: new Date() })
      .where(eq(s.perioExams.id, exam.id));
    return { ok: true, id: exam.id };
  } catch (e) {
    return fail(e);
  }
}

export async function finalizePerioExam(examId: number): Promise<ClinicalResult> {
  try {
    const ctx = await requirePermission("chart.edit");
    const exam = await openExam(ctx, id.parse(examId));
    const probed = Object.values(exam.teeth).some((t) => t.pd.some((v) => v != null));
    if (!probed) throw new Error("Nothing has been probed yet");
    await ctx.db.update(s.perioExams).set({ finalizedAt: new Date(), finalizedBy: ctx.user.id }).where(eq(s.perioExams.id, exam.id));
    await audit(ctx, "finalize", "perio_exam", exam.id, { patientId: exam.patientId });
    refresh();
    return { ok: true, id: exam.id };
  } catch (e) {
    return fail(e);
  }
}

/** Only an unfinished exam can be deleted (e.g. started by mistake). */
export async function deletePerioExam(examId: number): Promise<ClinicalResult> {
  try {
    const ctx = await requirePermission("chart.edit");
    const exam = await openExam(ctx, id.parse(examId));
    await ctx.db.delete(s.perioExams).where(eq(s.perioExams.id, exam.id));
    await audit(ctx, "delete", "perio_exam", exam.id, { patientId: exam.patientId });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- notes

const noteInput = z.object({
  noteId: id.optional(),
  patientId: id,
  parentId: id.optional(),
  noteDate: isoDate,
  providerId: z.coerce.number().int().positive().nullable(),
  body: z.string().trim().min(1, "The note is empty").max(20000, "Notes are limited to 20,000 characters"),
});

async function ownNote(ctx: Ctx, noteId: number) {
  const [n] = await ctx.db.select().from(s.clinicalNotes).where(and(eq(s.clinicalNotes.practiceId, ctx.practiceId), eq(s.clinicalNotes.id, noteId)));
  if (!n) throw new Error("Note not found");
  return n;
}

/** A draft can be edited by its author or by anyone who can sign notes (e.g. the dentist finishing an assistant's note). */
function canTouchDraft(ctx: Ctx, note: { authorId: number }) {
  return note.authorId === ctx.user.id || ctx.can("notes.sign");
}

/** Create or update a draft. With parentId it's an addendum to a signed note. */
export async function saveNote(input: z.input<typeof noteInput>): Promise<ClinicalResult> {
  try {
    const ctx = await requirePermission("chart.edit");
    const n = noteInput.parse(input);
    if (n.noteDate > ctx.today) throw new Error("Note date can't be in the future");
    const patient = await ownPatient(ctx, n.patientId);
    const providerId = await ownProvider(ctx, n.providerId);

    if (n.noteId) {
      const note = await ownNote(ctx, n.noteId);
      if (note.patientId !== patient.id) throw new Error("Note belongs to another patient");
      if (note.status === "signed") throw new Error("A signed note can't be changed — add an addendum");
      if (!canTouchDraft(ctx, note)) throw new Error("Only the author or a signing clinician can edit this draft");
      await ctx.db
        .update(s.clinicalNotes)
        .set({ body: n.body, noteDate: n.noteDate, providerId, updatedAt: new Date() })
        .where(eq(s.clinicalNotes.id, note.id));
      return { ok: true, id: note.id };
    }

    if (n.parentId) {
      const parent = await ownNote(ctx, n.parentId);
      if (parent.patientId !== patient.id) throw new Error("Note belongs to another patient");
      if (parent.status !== "signed") throw new Error("Edit the draft directly — addenda are for signed notes");
      if (parent.parentId) throw new Error("Add the addendum to the original note");
    }
    const [row] = await ctx.db
      .insert(s.clinicalNotes)
      .values({ practiceId: ctx.practiceId, patientId: patient.id, parentId: n.parentId ?? null, noteDate: n.noteDate, providerId, body: n.body, authorId: ctx.user.id })
      .returning({ id: s.clinicalNotes.id });
    await audit(ctx, "create", "clinical_note", row.id, { patientId: patient.id, addendumTo: n.parentId ?? null });
    refresh();
    return { ok: true, id: row.id };
  } catch (e) {
    return fail(e);
  }
}

/** Sign = lock. The signer's name and a hash of the exact text are stored. */
export async function signNote(noteId: number): Promise<ClinicalResult> {
  try {
    const ctx = await requirePermission("notes.sign");
    const note = await ownNote(ctx, id.parse(noteId));
    if (note.status === "signed") throw new Error("Already signed");
    const hash = createHash("sha256").update(note.body, "utf8").digest("hex");
    // the status guard makes a double click sign once
    const done = await ctx.db
      .update(s.clinicalNotes)
      .set({ status: "signed", signedAt: new Date(), signedBy: ctx.user.id, signedName: ctx.user.name, contentHash: hash, updatedAt: new Date() })
      .where(and(eq(s.clinicalNotes.id, note.id), eq(s.clinicalNotes.status, "draft")))
      .returning({ id: s.clinicalNotes.id });
    if (!done.length) throw new Error("Already signed");
    await audit(ctx, "sign", "clinical_note", note.id, { patientId: note.patientId, contentHash: hash });
    refresh();
    return { ok: true, id: note.id };
  } catch (e) {
    return fail(e);
  }
}

export async function deleteDraftNote(noteId: number): Promise<ClinicalResult> {
  try {
    const ctx = await requirePermission("chart.edit");
    const note = await ownNote(ctx, id.parse(noteId));
    if (note.status === "signed") throw new Error("Signed notes are part of the legal record and can't be deleted");
    if (note.authorId !== ctx.user.id) throw new Error("Only the author can delete a draft");
    await ctx.db.delete(s.clinicalNotes).where(and(eq(s.clinicalNotes.id, note.id), eq(s.clinicalNotes.status, "draft")));
    await audit(ctx, "delete", "clinical_note", note.id, { patientId: note.patientId });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- templates

const templateInput = z.object({
  id: id.optional(),
  name: z.string().trim().min(1, "Name the template").max(80),
  category: z.string().trim().max(40).optional(),
  body: z.string().trim().min(1, "The template is empty").max(10000),
});

export async function saveTemplate(input: z.input<typeof templateInput>): Promise<ClinicalResult> {
  try {
    const ctx = await requirePermission("templates.manage");
    const t = templateInput.parse(input);
    if (t.id) {
      const done = await ctx.db
        .update(s.noteTemplates)
        .set({ name: t.name, category: t.category || null, body: t.body, updatedAt: new Date() })
        .where(and(eq(s.noteTemplates.practiceId, ctx.practiceId), eq(s.noteTemplates.id, t.id)))
        .returning({ id: s.noteTemplates.id });
      if (!done.length) throw new Error("Template not found");
      await audit(ctx, "update", "note_template", t.id);
      refresh();
      return { ok: true, id: t.id };
    }
    const [row] = await ctx.db
      .insert(s.noteTemplates)
      .values({ practiceId: ctx.practiceId, name: t.name, category: t.category || null, body: t.body, createdBy: ctx.user.id })
      .returning({ id: s.noteTemplates.id });
    await audit(ctx, "create", "note_template", row.id);
    refresh();
    return { ok: true, id: row.id };
  } catch (e) {
    return fail(e);
  }
}

export async function setTemplateActive(templateId: number, active: boolean): Promise<ClinicalResult> {
  try {
    const ctx = await requirePermission("templates.manage");
    const done = await ctx.db
      .update(s.noteTemplates)
      .set({ active: !!active, updatedAt: new Date() })
      .where(and(eq(s.noteTemplates.practiceId, ctx.practiceId), eq(s.noteTemplates.id, id.parse(templateId))))
      .returning({ id: s.noteTemplates.id });
    if (!done.length) throw new Error("Template not found");
    await audit(ctx, active ? "activate" : "retire", "note_template", templateId);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
