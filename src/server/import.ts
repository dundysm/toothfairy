import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { schema as s } from "@/db";
import { readTable } from "@/lib/csv";
import { autoMap, type EntityKey } from "@/lib/import/fields";
import { audit, type Ctx } from "@/lib/session";

async function ownDraft(ctx: Ctx, batchId: number) {
  const [b] = await ctx.db.select().from(s.importBatches).where(and(eq(s.importBatches.practiceId, ctx.practiceId), eq(s.importBatches.id, batchId)));
  if (!b) throw new Error("Import not found");
  if (b.status !== "draft") throw new Error(`This import is ${b.status}; start a new one to change files`);
  return b;
}

/** Store an uploaded file's text (called by the upload route after decoding). */
export async function storeImportFile(ctx: Ctx, batchId: number, entity: EntityKey, filename: string, text: string) {
  await ownDraft(ctx, batchId);
  const t = readTable(text);
  if (!t.headers.length) throw new Error("That file is empty");
  if (!t.rows.length) throw new Error("That file has a heading row but no data");
  const mapping = autoMap(entity, t.headers);
  const values = { filename: filename.slice(0, 200), content: text, rowCount: t.rows.length, headers: t.headers, mapping, uploadedAt: new Date() };
  const [cur] = await ctx.db.select({ id: s.importFiles.id }).from(s.importFiles).where(and(eq(s.importFiles.batchId, batchId), eq(s.importFiles.entity, entity)));
  if (cur) await ctx.db.update(s.importFiles).set(values).where(eq(s.importFiles.id, cur.id));
  else await ctx.db.insert(s.importFiles).values({ ...values, practiceId: ctx.practiceId, batchId, entity });
  await ctx.db.update(s.importBatches).set({ report: null }).where(eq(s.importBatches.id, batchId));
  await audit(ctx, "upload", "import_file", batchId, { entity, filename, rows: t.rows.length });
  return { rows: t.rows.length, mapped: Object.values(mapping).filter((v) => v != null).length };
}


export async function listImportBatches(ctx: Ctx) {
  return ctx.db
    .select({ batch: s.importBatches, by: s.users.name })
    .from(s.importBatches)
    .leftJoin(s.users, eq(s.users.id, s.importBatches.createdBy))
    .where(eq(s.importBatches.practiceId, ctx.practiceId))
    .orderBy(desc(s.importBatches.id));
}

export async function getImportBatch(ctx: Ctx, batchId: number) {
  const [b] = await ctx.db.select().from(s.importBatches).where(and(eq(s.importBatches.practiceId, ctx.practiceId), eq(s.importBatches.id, batchId)));
  if (!b) return null;
  const files = await ctx.db.select().from(s.importFiles).where(eq(s.importFiles.batchId, b.id));
  return {
    batch: b,
    files: files.map((f) => {
      const t = readTable(f.content);
      return { entity: f.entity as EntityKey, filename: f.filename, rowCount: f.rowCount, headers: f.headers, mapping: f.mapping, preview: t.rows.slice(0, 4), uploadedAt: f.uploadedAt.toISOString() };
    }),
  };
}
