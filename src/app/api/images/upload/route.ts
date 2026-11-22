import { storeImage, ImageError } from "@/db/image-store";
import { schema as s } from "@/db";
import { getContext, audit } from "@/lib/session";
import { isISODate } from "@/lib/dates";
import { isValidTooth } from "@/lib/teeth";

/*
 * Upload X-rays / photos for a patient (multipart). Optional mountId + slot
 * drops a film into a mount. Outside the proxy so big pano / DICOM files
 * aren't cut off; the session and role are checked here.
 */

const KINDS = new Set<string>(s.imageKind.enumValues);

export async function POST(req: Request) {
  let ctx;
  try {
    ctx = await getContext();
  } catch {
    return Response.json({ error: "Sign in again" }, { status: 401 });
  }
  if (!ctx.can("chart.edit")) return Response.json({ error: "Your role can't add images" }, { status: 403 });
  const form = await req.formData();
  const patientId = Number(form.get("patientId"));
  const kind = String(form.get("kind") ?? "other");
  const takenOn = String(form.get("takenOn") ?? "");
  const teeth = String(form.get("teeth") ?? "")
    .split(/[\s,]+/)
    .map((t) => t.trim().toUpperCase().replace(/^#/, ""))
    .filter(Boolean);
  const mountId = Number(form.get("mountId")) || null;
  const slot = form.get("slot") ? String(form.get("slot")) : null;
  const files = form.getAll("file").filter((f): f is File => f instanceof File);
  if (!Number.isInteger(patientId) || patientId <= 0) return Response.json({ error: "Missing patient" }, { status: 400 });
  if (!KINDS.has(kind)) return Response.json({ error: "Unknown image type" }, { status: 400 });
  if (takenOn && !isISODate(takenOn)) return Response.json({ error: "Bad date" }, { status: 400 });
  if (takenOn > ctx.today) return Response.json({ error: "The date can't be in the future" }, { status: 400 });
  if (teeth.some((t) => !isValidTooth(t))) return Response.json({ error: "Teeth must be 1-32 or A-T" }, { status: 400 });
  if (!files.length) return Response.json({ error: "No file" }, { status: 400 });
  if (mountId && files.length > 1) return Response.json({ error: "One image per slot" }, { status: 400 });
  const saved = [];
  for (const f of files) {
    try {
      const r = await storeImage(ctx.db, {
        practiceId: ctx.practiceId,
        patientId,
        bytes: new Uint8Array(await f.arrayBuffer()),
        kind: kind as (typeof s.imageKind.enumValues)[number],
        teeth,
        takenOn: takenOn || null,
        description: String(form.get("description") ?? "").trim().slice(0, 500) || null,
        mountId,
        slot,
        source: "upload",
        createdBy: ctx.user.id,
        today: ctx.today,
      });
      saved.push(r);
      await audit(ctx, "upload", "image", r.id, { patientId, kind, filename: f.name, mountId, slot });
    } catch (e) {
      const msg = e instanceof ImageError ? e.message : "The image couldn't be saved";
      return Response.json({ error: files.length > 1 ? `${f.name}: ${msg}` : msg, saved: saved.length }, { status: 400 });
    }
  }
  return Response.json({ ok: true, saved });
}
