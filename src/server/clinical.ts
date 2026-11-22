import { and, asc, desc, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { schema as s } from "@/db";
import type { Ctx } from "@/lib/session";

/*
 * Clinical record queries: perio exams, progress notes, note templates.
 * All scoped to ctx.practiceId.
 */

const author = alias(s.users, "author");
const signer = alias(s.users, "signer");
const finalizer = alias(s.users, "finalizer");

export function listPerioExams(ctx: Ctx, patientId: number) {
  return ctx.db
    .select({ exam: s.perioExams, provider: s.providers.abbr, finalizedByName: finalizer.name })
    .from(s.perioExams)
    .leftJoin(s.providers, eq(s.providers.id, s.perioExams.providerId))
    .leftJoin(finalizer, eq(finalizer.id, s.perioExams.finalizedBy))
    .where(and(eq(s.perioExams.practiceId, ctx.practiceId), eq(s.perioExams.patientId, patientId)))
    .orderBy(desc(s.perioExams.examDate), desc(s.perioExams.id));
}

export async function getPerioExam(ctx: Ctx, examId: number) {
  const [r] = await ctx.db
    .select({ exam: s.perioExams, provider: s.providers, finalizedByName: finalizer.name })
    .from(s.perioExams)
    .leftJoin(s.providers, eq(s.providers.id, s.perioExams.providerId))
    .leftJoin(finalizer, eq(finalizer.id, s.perioExams.finalizedBy))
    .where(and(eq(s.perioExams.practiceId, ctx.practiceId), eq(s.perioExams.id, examId)));
  return r ?? null;
}

export async function listNotes(ctx: Ctx, patientId: number) {
  const rows = await ctx.db
    .select({
      note: s.clinicalNotes,
      authorName: author.name,
      signerName: signer.name,
      provider: s.providers.abbr,
    })
    .from(s.clinicalNotes)
    .innerJoin(author, eq(author.id, s.clinicalNotes.authorId))
    .leftJoin(signer, eq(signer.id, s.clinicalNotes.signedBy))
    .leftJoin(s.providers, eq(s.providers.id, s.clinicalNotes.providerId))
    .where(and(eq(s.clinicalNotes.practiceId, ctx.practiceId), eq(s.clinicalNotes.patientId, patientId)))
    .orderBy(desc(s.clinicalNotes.noteDate), desc(s.clinicalNotes.id));
  // addenda hang under their note, oldest first
  const top = rows.filter((r) => !r.note.parentId);
  return top.map((r) => ({
    ...r,
    addenda: rows.filter((a) => a.note.parentId === r.note.id).sort((a, b) => a.note.id - b.note.id),
  }));
}

export function listTemplates(ctx: Ctx, opts: { includeInactive?: boolean } = {}) {
  return ctx.db
    .select()
    .from(s.noteTemplates)
    .where(and(eq(s.noteTemplates.practiceId, ctx.practiceId), opts.includeInactive ? undefined : eq(s.noteTemplates.active, true)))
    .orderBy(asc(s.noteTemplates.category), asc(s.noteTemplates.name));
}

/** "D2392 Resin composite, 2 surfaces #30 MO" for each procedure completed for this patient on a date. */
export async function proceduresOn(ctx: Ctx, patientId: number, date: string) {
  const rows = await ctx.db
    .select({ code: s.procedureCodes.code, description: s.procedureCodes.description, tooth: s.chartEntries.tooth, surfaces: s.chartEntries.surfaces, area: s.chartEntries.area })
    .from(s.chartEntries)
    .innerJoin(s.procedureCodes, eq(s.procedureCodes.id, s.chartEntries.procedureCodeId))
    .where(
      and(
        eq(s.chartEntries.practiceId, ctx.practiceId),
        eq(s.chartEntries.patientId, patientId),
        eq(s.chartEntries.status, "completed"),
        eq(s.chartEntries.completedOn, date),
      ),
    )
    .orderBy(asc(s.chartEntries.id));
  return rows.map((r) => {
    const where = [r.tooth ? `#${r.tooth}` : null, r.surfaces, r.area].filter(Boolean).join(" ");
    return `${r.code} ${r.description}${where ? ` ${where}` : ""}`;
  });
}

/** Teeth charted as missing (or extracted) — to pre-mark a first perio exam. */
export async function missingTeeth(ctx: Ctx, patientId: number) {
  const rows = await ctx.db
    .select({ tooth: s.chartEntries.tooth, code: s.procedureCodes.code, status: s.chartEntries.status })
    .from(s.chartEntries)
    .innerJoin(s.procedureCodes, eq(s.procedureCodes.id, s.chartEntries.procedureCodeId))
    .where(and(eq(s.chartEntries.practiceId, ctx.practiceId), eq(s.chartEntries.patientId, patientId)));
  const missing = new Set<string>();
  for (const r of rows) {
    if (!r.tooth) continue;
    if (r.code === "X-MISSING" || (r.status === "completed" && /^D71[0-9]{2}$/.test(r.code)) || (r.status === "existing" && /^D71/.test(r.code))) missing.add(r.tooth);
  }
  return [...missing];
}
