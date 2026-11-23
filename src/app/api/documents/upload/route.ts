import { storeDocument, DocumentError } from "@/db/doc-store";
import { DOC_CATEGORIES, type DocCategory } from "@/lib/documents";
import { isISODate } from "@/lib/dates";
import { audit, getContext } from "@/lib/session";

/*
 * Upload documents for a patient (multipart, one or more "file" parts).
 * Outside the proxy so big scans aren't cut off; the session and role are
 * checked here. Each file is checked by its contents (src/lib/documents.ts).
 */

export async function POST(req: Request) {
  let ctx;
  try {
    ctx = await getContext();
  } catch {
    return Response.json({ error: "Sign in again" }, { status: 401 });
  }
  if (!ctx.can("patients.edit")) return Response.json({ error: "Your role can't add documents" }, { status: 403 });
  const form = await req.formData();
  const patientId = Number(form.get("patientId"));
  const category = String(form.get("category") ?? "other");
  const documentDate = String(form.get("documentDate") || ctx.today);
  const claimId = Number(form.get("claimId")) || null;
  const referralId = Number(form.get("referralId")) || null;
  const title = String(form.get("title") ?? "").trim().slice(0, 120) || null;
  const note = String(form.get("note") ?? "").trim().slice(0, 500) || null;
  const files = form.getAll("file").filter((f): f is File => f instanceof File);
  if (!Number.isInteger(patientId) || patientId <= 0) return Response.json({ error: "Missing patient" }, { status: 400 });
  if (!(category in DOC_CATEGORIES)) return Response.json({ error: "Unknown category" }, { status: 400 });
  if (!isISODate(documentDate)) return Response.json({ error: "Bad date" }, { status: 400 });
  if (!files.length) return Response.json({ error: "No file" }, { status: 400 });
  if (files.length > 20) return Response.json({ error: "Up to 20 files at a time" }, { status: 400 });
  const saved: { id: number; title: string }[] = [];
  const failed: string[] = [];
  for (const f of files) {
    try {
      const r = await storeDocument(ctx.db, {
        practiceId: ctx.practiceId,
        patientId,
        bytes: new Uint8Array(await f.arrayBuffer()),
        filename: f.name || "document",
        category: category as DocCategory,
        title: files.length === 1 ? title : null,
        documentDate,
        note,
        claimId,
        referralId,
        createdBy: ctx.user.id,
        today: ctx.today,
      });
      saved.push(r);
      await audit(ctx, "upload", "document", r.id, { patientId, category, filename: f.name, size: f.size, claimId, referralId });
    } catch (e) {
      failed.push(`${f.name}: ${e instanceof DocumentError ? e.message : "couldn't be saved"}`);
    }
  }
  if (!saved.length) return Response.json({ error: failed.join("; ") }, { status: 400 });
  return Response.json({ ok: true, saved, failed });
}
