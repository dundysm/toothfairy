import { and, eq } from "drizzle-orm";
import { schema as s } from "@/db";
import { readImageFile } from "@/db/image-store";
import { audit, getContext } from "@/lib/session";

/* Serve an image: ?v=thumb | preview (default) | original. Originals are a download and are audited. */

const TYPES: Record<string, string> = { jpeg: "image/jpeg", png: "image/png", tiff: "image/tiff", webp: "image/webp", heif: "image/heic", dicom: "application/dicom" };
const EXT: Record<string, string> = { jpeg: "jpg", png: "png", tiff: "tif", webp: "webp", heif: "heic", dicom: "dcm" };

export async function GET(req: Request, { params }: RouteContext<"/api/images/[id]">) {
  let ctx;
  try {
    ctx = await getContext();
  } catch {
    return new Response("Sign in again", { status: 401 });
  }
  if (!ctx.can("chart.view")) return new Response("Not allowed", { status: 403 });
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return new Response("Not found", { status: 404 });
  const [row] = await ctx.db
    .select({ img: s.images, chartNo: s.patients.chartNo })
    .from(s.images)
    .innerJoin(s.patients, eq(s.patients.id, s.images.patientId))
    .where(and(eq(s.images.practiceId, ctx.practiceId), eq(s.images.id, id)));
  if (!row) return new Response("Not found", { status: 404 });
  const v = new URL(req.url).searchParams.get("v") ?? "preview";
  try {
    if (v === "original") {
      const body = await readImageFile(row.img.storageKey, "orig");
      await audit(ctx, "download", "image", row.img.id, { patientId: row.img.patientId });
      const name = `${row.chartNo}-${row.img.takenOn}-${row.img.kind}-${row.img.id}.${EXT[row.img.format] ?? "bin"}`;
      return new Response(new Uint8Array(body), {
        headers: { "Content-Type": TYPES[row.img.format] ?? "application/octet-stream", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "private, no-store" },
      });
    }
    const variant = v === "thumb" ? "thumb" : "preview";
    const body = await readImageFile(row.img.storageKey, variant);
    return new Response(new Uint8Array(body), {
      headers: { "Content-Type": variant === "thumb" ? "image/jpeg" : "image/png", "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" },
    });
  } catch {
    return new Response("The image file is missing from storage", { status: 410 });
  }
}
