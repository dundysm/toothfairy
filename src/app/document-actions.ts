"use server";

import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { archiveDocument, restoreDocument, updateDocument } from "@/db/doc-store";
import { isISODate } from "@/lib/dates";
import { DOC_CATEGORIES, type DocCategory } from "@/lib/documents";
import { audit, requirePermission } from "@/lib/session";

export type DocResult = { ok: true } | { ok: false; error: string };

function fail(e: unknown): DocResult {
  unstable_rethrow(e);
  if (e instanceof z.ZodError) return { ok: false, error: e.issues[0].message };
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

const id = z.number().int().positive();
const editInput = z.object({
  title: z.string().trim().min(1, "Give it a title").max(120),
  category: z.string().refine((c): c is DocCategory => c in DOC_CATEGORIES, "Unknown category"),
  documentDate: z.string().refine(isISODate, "Pick a date"),
  note: z.string().trim().max(500).nullish().transform((v) => v || null),
  claimId: id.nullable(),
  referralId: id.nullable(),
});

export async function editDocument(docId: number, input: z.input<typeof editInput>): Promise<DocResult> {
  try {
    const ctx = await requirePermission("patients.edit");
    const v = editInput.parse(input);
    await updateDocument(ctx.db, ctx.practiceId, id.parse(docId), { ...v, category: v.category as DocCategory }, ctx.today);
    await audit(ctx, "update", "document", docId, v);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function archiveDoc(docId: number, reason: string | null): Promise<DocResult> {
  try {
    const ctx = await requirePermission("patients.edit");
    const r = z.string().trim().max(300).nullable().parse(reason) || null;
    await archiveDocument(ctx.db, ctx.practiceId, ctx.user.id, id.parse(docId), r);
    await audit(ctx, "archive", "document", docId, { reason: r });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function restoreDoc(docId: number): Promise<DocResult> {
  try {
    const ctx = await requirePermission("patients.edit");
    await restoreDocument(ctx.db, ctx.practiceId, id.parse(docId));
    await audit(ctx, "restore", "document", docId);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
