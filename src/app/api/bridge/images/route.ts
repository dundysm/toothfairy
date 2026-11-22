import { and, eq } from "drizzle-orm";
import { schema as s } from "@/db";
import { ImageError, storeImage } from "@/db/image-store";
import { isISODate, todayISO } from "@/lib/dates";
import { bridgeDevice } from "@/server/bridge-auth";

/*
 * The bridge agent uploads a new image from the imaging software's export
 * folder. The patient is the one Toothfairy last opened on that computer
 * (patientId), or matched by chart number (e.g. the DICOM Patient ID).
 */

const KINDS = new Set<string>(s.imageKind.enumValues);

export async function POST(req: Request) {
  const dev = await bridgeDevice(req);
  if (!dev) return Response.json({ error: "Unknown or revoked token" }, { status: 401 });
  const { db, device, practice } = dev;
  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return Response.json({ error: "No file" }, { status: 400 });
  const kind = String(form.get("kind") ?? "other");
  const takenOn = String(form.get("takenOn") ?? "");
  let patientId = Number(form.get("patientId")) || null;
  const chartNo = String(form.get("chartNo") ?? "").trim();
  if (!patientId && chartNo) {
    const [p] = await db.select({ id: s.patients.id }).from(s.patients).where(and(eq(s.patients.practiceId, practice.id), eq(s.patients.chartNo, chartNo)));
    patientId = p?.id ?? null;
  }
  if (!patientId) return Response.json({ error: "No patient: open the patient in Toothfairy first, or include a chart number" }, { status: 400 });
  try {
    const today = todayISO(practice.timezone);
    const r = await storeImage(db, {
      practiceId: practice.id,
      patientId,
      bytes: new Uint8Array(await file.arrayBuffer()),
      kind: (KINDS.has(kind) ? kind : "other") as (typeof s.imageKind.enumValues)[number],
      takenOn: isISODate(takenOn) && takenOn <= today ? takenOn : null,
      description: `From ${device.name}: ${file.name}`.slice(0, 500),
      source: `bridge:${device.name}`,
      createdBy: null,
      today,
    });
    await db.insert(s.auditEvents).values({ practiceId: practice.id, userId: null, actor: `Imaging bridge: ${device.name}`, action: "upload", entity: "image", entityId: r.id, data: { patientId, filename: file.name } });
    return Response.json({ ok: true, ...r, patientId });
  } catch (e) {
    return Response.json({ error: e instanceof ImageError ? e.message : "The image couldn't be saved" }, { status: 400 });
  }
}
