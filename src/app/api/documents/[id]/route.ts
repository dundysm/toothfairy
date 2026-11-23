import { and, eq } from "drizzle-orm";
import { schema as s } from "@/db";
import { readDocFile } from "@/db/doc-store";
import { safeFilename } from "@/lib/documents";
import { audit, getContext } from "@/lib/session";

/*
 * Serve a document: ?v=thumb | view (default) | download.
 * view shows PDFs and images in the browser; anything else downloads.
 * Every view and download of the file itself is audited.
 */

export async function GET(req: Request, { params }: RouteContext<"/api/documents/[id]">) {
  let ctx;
  try {
    ctx = await getContext();
  } catch {
    return new Response("Sign in again", { status: 401 });
  }
  if (!ctx.can("patients.view")) return new Response("Not allowed", { status: 403 });
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return new Response("Not found", { status: 404 });
  const [d] = await ctx.db.select().from(s.documents).where(and(eq(s.documents.practiceId, ctx.practiceId), eq(s.documents.id, id)));
  if (!d) return new Response("Not found", { status: 404 });
  const v = new URL(req.url).searchParams.get("v") ?? "view";
  const base = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
  try {
    if (v === "thumb") {
      if (!d.hasPreview) return new Response("No thumbnail", { status: 404 });
      return new Response(new Uint8Array(await readDocFile(d.storageKey, "thumb")), { headers: { ...base, "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=3600" } });
    }
    const inlinePdf = v === "view" && d.kind === "pdf";
    const inlineImage = v === "view" && d.kind === "image" && d.hasPreview;
    if (inlineImage) {
      await audit(ctx, "view", "document", d.id, { patientId: d.patientId });
      return new Response(new Uint8Array(await readDocFile(d.storageKey, "preview")), {
        headers: { ...base, "Content-Type": "image/png", "Content-Security-Policy": "sandbox; default-src 'none'" },
      });
    }
    const body = await readDocFile(d.storageKey, "bin");
    await audit(ctx, inlinePdf ? "view" : "download", "document", d.id, { patientId: d.patientId });
    const name = safeFilename(d.filename);
    return new Response(new Uint8Array(body), {
      headers: {
        ...base,
        "Content-Type": d.mimeType,
        "Content-Disposition": `${inlinePdf ? "inline" : "attachment"}; filename="${name}"`,
        // the browser's own PDF viewer; nothing on the page may load from elsewhere
        "Content-Security-Policy": "default-src 'none'; object-src 'self'; style-src 'unsafe-inline'; img-src 'self' data:",
      },
    });
  } catch {
    return new Response("The file is missing from storage", { status: 410 });
  }
}
