import { getContext } from "@/lib/session";
import { decodeText } from "@/lib/csv";
import { ENTITY_KEYS, type EntityKey } from "@/lib/import/fields";
import { storeImportFile } from "@/server/import";

/*
 * Upload one export file into a draft import (multipart: entity + file).
 * Kept out of the proxy so large exports aren't cut off at its 10 MB buffer;
 * the session and role are checked here instead.
 */

const MAX_BYTES = 200 * 1024 * 1024;

export async function POST(req: Request, { params }: RouteContext<"/api/import/[batchId]/files">) {
  let ctx;
  try {
    ctx = await getContext();
  } catch {
    return Response.json({ error: "Sign in again" }, { status: 401 });
  }
  if (!ctx.can("practice.manage")) return Response.json({ error: "Only the practice owner can import data" }, { status: 403 });
  const batchId = Number((await params).batchId);
  if (!Number.isInteger(batchId) || batchId <= 0) return Response.json({ error: "Bad import id" }, { status: 400 });
  const form = await req.formData();
  const entity = String(form.get("entity") ?? "");
  const file = form.get("file");
  if (!(ENTITY_KEYS as readonly string[]).includes(entity)) return Response.json({ error: "Unknown file type" }, { status: 400 });
  if (!(file instanceof File)) return Response.json({ error: "No file" }, { status: 400 });
  if (file.size > MAX_BYTES) return Response.json({ error: "That file is over 200 MB; split it or ask for help with a larger conversion" }, { status: 413 });
  try {
    const text = decodeText(new Uint8Array(await file.arrayBuffer()));
    const r = await storeImportFile(ctx, batchId, entity as EntityKey, file.name, text);
    return Response.json({ ok: true, ...r });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
  }
}
