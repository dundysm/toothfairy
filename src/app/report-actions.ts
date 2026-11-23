"use server";

import { and, eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { schema as s } from "@/db";
import { runReport, type ReportResult } from "@/db/report-builder";
import { checkSpec, SOURCES, type ReportSpec } from "@/lib/report-builder";
import { audit, getContext, PermissionError, requirePermission, type Ctx } from "@/lib/session";

export type RunResult = { ok: true; result: ReportResult } | { ok: false; error: string };
export type SaveResult = { ok: true; id: number } | { ok: false; error: string };

function fail(e: unknown): { ok: false; error: string } {
  unstable_rethrow(e);
  if (e instanceof z.ZodError) return { ok: false, error: e.issues[0].message };
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

const PREVIEW_ROWS = 500;

/** A spec this user may run: valid, and from a source their role can see. */
async function allowedSpec(input: unknown): Promise<{ ctx: Ctx; spec: ReportSpec }> {
  const ctx = await requirePermission("reports.view");
  const c = checkSpec(input);
  if (!c.ok) throw new Error(c.error);
  const need = SOURCES[c.spec.source].permission;
  if (!ctx.can(need)) throw new PermissionError(`Your role can't see ${SOURCES[c.spec.source].label.toLowerCase()}.`);
  return { ctx, spec: c.spec };
}

export async function runCustomReport(input: unknown): Promise<RunResult> {
  try {
    const { ctx, spec } = await allowedSpec(input);
    const result = await runReport(ctx.db, { P: ctx.practiceId, today: ctx.today, tz: ctx.practice.timezone }, spec, PREVIEW_ROWS);
    return { ok: true, result };
  } catch (e) {
    return fail(e);
  }
}

const nameInput = z.string().trim().min(1, "Give the report a name").max(120);
const descInput = z.string().trim().max(300).nullish();

/** Save a report for everyone who can see reports (new when id is null). */
export async function saveCustomReport(reportId: number | null, name: string, description: string | null, input: unknown): Promise<SaveResult> {
  try {
    const { ctx, spec } = await allowedSpec(input);
    const n = nameInput.parse(name);
    const d = descInput.parse(description) || null;
    if (reportId != null) {
      const rid = z.number().int().positive().parse(reportId);
      const [r] = await ctx.db
        .update(s.savedReports)
        .set({ name: n, description: d, spec, updatedBy: ctx.user.id, updatedAt: new Date() })
        .where(and(eq(s.savedReports.practiceId, ctx.practiceId), eq(s.savedReports.id, rid)))
        .returning({ id: s.savedReports.id });
      if (!r) throw new Error("That report no longer exists.");
      await audit(ctx, "update", "saved_report", r.id, { name: n, source: spec.source });
      refresh();
      return { ok: true, id: r.id };
    }
    const [r] = await ctx.db
      .insert(s.savedReports)
      .values({ practiceId: ctx.practiceId, name: n, description: d, spec, createdBy: ctx.user.id, updatedBy: ctx.user.id })
      .returning({ id: s.savedReports.id });
    await audit(ctx, "create", "saved_report", r.id, { name: n, source: spec.source });
    refresh();
    return { ok: true, id: r.id };
  } catch (e) {
    return fail(e);
  }
}

export async function deleteCustomReport(reportId: number): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const ctx = await requirePermission("reports.view");
    const rid = z.number().int().positive().parse(reportId);
    const [r] = await ctx.db
      .delete(s.savedReports)
      .where(and(eq(s.savedReports.practiceId, ctx.practiceId), eq(s.savedReports.id, rid)))
      .returning({ id: s.savedReports.id, name: s.savedReports.name, spec: s.savedReports.spec });
    if (!r) throw new Error("That report no longer exists.");
    await audit(ctx, "delete", "saved_report", r.id, { name: r.name, spec: r.spec });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Export CSV buttons on built-in lists build the file in the browser; this records that it happened. */
export async function logCsvExport(what: string, rows: number): Promise<void> {
  const ctx = await getContext();
  await audit(ctx, "export", "csv", null, { what: z.string().max(120).parse(what), rows: z.number().int().min(0).parse(rows) });
}
