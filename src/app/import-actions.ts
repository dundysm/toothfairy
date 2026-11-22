"use server";

import fs from "node:fs";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { redirect, unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { schema as s } from "@/db";
import { planBatch, runImport, summarize, undoImport } from "@/db/importer";
import { isISODate } from "@/lib/dates";
import { ENTITIES, ENTITY_KEYS } from "@/lib/import/fields";
import { storeImportFile } from "@/server/import";
import { audit, requirePermission, type Ctx } from "@/lib/session";

/*
 * Data migration. Owner only (practice.manage): an import touches every part
 * of the practice. Uploads go through /api/import/[batchId]/files (no
 * server-action size limit); everything else is here.
 */

export type ImportResult = { ok: true; id?: number; message?: string } | { ok: false; error: string };

const id = z.coerce.number().int().positive();
const entityKey = z.enum(ENTITY_KEYS);

function fail(e: unknown): ImportResult {
  unstable_rethrow(e);
  if (e instanceof z.ZodError) return { ok: false, error: e.issues[0].message };
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

async function ownBatch(ctx: Ctx, batchId: number, draftOnly = true) {
  const [b] = await ctx.db.select().from(s.importBatches).where(and(eq(s.importBatches.practiceId, ctx.practiceId), eq(s.importBatches.id, batchId)));
  if (!b) throw new Error("Import not found");
  if (draftOnly && b.status !== "draft") throw new Error(`This import is ${b.status}; start a new one to change files`);
  return b;
}

/** Changing files or mappings makes an earlier check stale. */
async function clearReport(ctx: Ctx, batchId: number) {
  await ctx.db.update(s.importBatches).set({ report: null }).where(eq(s.importBatches.id, batchId));
}

export async function createImportBatch(): Promise<ImportResult> {
  let newId: number;
  try {
    const ctx = await requirePermission("practice.manage");
    const [b] = await ctx.db
      .insert(s.importBatches)
      .values({ practiceId: ctx.practiceId, source: "dentrix", options: { ledgerMode: "history", cutoverDate: ctx.today, closeBooks: true }, createdBy: ctx.user.id })
      .returning({ id: s.importBatches.id });
    newId = b.id;
    await audit(ctx, "create", "import_batch", b.id);
  } catch (e) {
    return fail(e);
  }
  redirect(`/import/${newId}`);
}

export async function removeImportFile(batchId: number, entity: string): Promise<ImportResult> {
  try {
    const ctx = await requirePermission("practice.manage");
    const b = await ownBatch(ctx, id.parse(batchId));
    await ctx.db.delete(s.importFiles).where(and(eq(s.importFiles.batchId, b.id), eq(s.importFiles.entity, entityKey.parse(entity))));
    await clearReport(ctx, b.id);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function saveImportMapping(batchId: number, entity: string, mapping: Record<string, number | null>): Promise<ImportResult> {
  try {
    const ctx = await requirePermission("practice.manage");
    const b = await ownBatch(ctx, id.parse(batchId));
    const ek = entityKey.parse(entity);
    const [file] = await ctx.db.select().from(s.importFiles).where(and(eq(s.importFiles.batchId, b.id), eq(s.importFiles.entity, ek)));
    if (!file) throw new Error("Upload the file first");
    const clean: Record<string, number | null> = {};
    for (const f of ENTITIES[ek].fields) {
      const v = mapping[f.key];
      clean[f.key] = typeof v === "number" && Number.isInteger(v) && v >= 0 && v < file.headers.length ? v : null;
    }
    await ctx.db.update(s.importFiles).set({ mapping: clean }).where(eq(s.importFiles.id, file.id));
    await clearReport(ctx, b.id);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function setImportOptions(batchId: number, opts: { cutoverDate: string; closeBooks: boolean }): Promise<ImportResult> {
  try {
    const ctx = await requirePermission("practice.manage");
    const b = await ownBatch(ctx, id.parse(batchId));
    if (!isISODate(opts.cutoverDate)) throw new Error("Pick the conversion date");
    await ctx.db.update(s.importBatches).set({ options: { ...b.options, cutoverDate: opts.cutoverDate, closeBooks: !!opts.closeBooks }, report: null }).where(eq(s.importBatches.id, b.id));
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Dry run: everything the import would do, nothing written. */
export async function checkImport(batchId: number): Promise<ImportResult> {
  try {
    const ctx = await requirePermission("practice.manage");
    const b = await ownBatch(ctx, id.parse(batchId));
    const plan = await planBatch(ctx.db, ctx.practiceId, b.id, ctx.today);
    const report = { ...summarize(plan), checkedAt: new Date().toISOString() };
    await ctx.db.update(s.importBatches).set({ report, options: { ...b.options, ledgerMode: plan.ledgerMode } }).where(eq(s.importBatches.id, b.id));
    await audit(ctx, "check", "import_batch", b.id, { errors: plan.errors.length, warnings: plan.warnings.length });
    refresh();
    return { ok: true, message: plan.errors.length ? `${plan.errors.length} problem${plan.errors.length === 1 ? "" : "s"} to fix` : "Ready to import" };
  } catch (e) {
    return fail(e);
  }
}

export async function runImportNow(batchId: number): Promise<ImportResult> {
  try {
    const ctx = await requirePermission("practice.manage");
    const b = await ownBatch(ctx, id.parse(batchId));
    if (!b.report || !(b.report as { checkedAt?: string }).checkedAt) throw new Error("Run Check first");
    const report = await runImport(ctx.db, ctx.practiceId, b.id, { id: ctx.user.id, name: ctx.user.name }, ctx.today);
    refresh();
    return { ok: true, message: `Imported ${report.totals.patients} patients` };
  } catch (e) {
    return fail(e);
  }
}

export async function undoImportNow(batchId: number): Promise<ImportResult> {
  try {
    const ctx = await requirePermission("practice.manage");
    const b = await ownBatch(ctx, id.parse(batchId), false);
    const r = await undoImport(ctx.db, ctx.practiceId, b.id, { id: ctx.user.id, name: ctx.user.name });
    refresh();
    return { ok: true, message: `Removed ${r.removed} imported records` };
  } catch (e) {
    return fail(e);
  }
}

/** Totals typed in from the old system's reports, kept with the batch for the comparison. */
export async function saveReconcileTotals(batchId: number, totals: Record<string, string>): Promise<ImportResult> {
  try {
    const ctx = await requirePermission("practice.manage");
    const b = await ownBatch(ctx, id.parse(batchId), false);
    const clean = Object.fromEntries(Object.entries(totals).map(([k, v]) => [k.slice(0, 40), String(v).slice(0, 40)]));
    await ctx.db.update(s.importBatches).set({ reconcile: clean }).where(eq(s.importBatches.id, b.id));
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Development only: load docs/sample-dentrix-export into a draft import. */
export async function loadSampleExport(batchId: number): Promise<ImportResult> {
  try {
    if (process.env.NODE_ENV === "production") throw new Error("Not available in production");
    const ctx = await requirePermission("practice.manage");
    const b = await ownBatch(ctx, id.parse(batchId));
    const dir = path.join(process.cwd(), "docs", "sample-dentrix-export");
    let n = 0;
    for (const e of ENTITY_KEYS) {
      const file = path.join(dir, `${e}.csv`);
      if (!fs.existsSync(file)) continue;
      await storeImportFile(ctx, b.id, e, `${e}.csv`, fs.readFileSync(file, "utf8"));
      n++;
    }
    refresh();
    return { ok: true, message: `Loaded ${n} sample files` };
  } catch (e) {
    return fail(e);
  }
}
