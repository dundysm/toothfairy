import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import sharp, { type Sharp } from "sharp";
import * as s from "./schema";
import type { AnyDb } from "./recall-setup";
import { DicomError, isDicom, parseDicom, toGray8 } from "../lib/dicom";
import { slotOf } from "../lib/mounts";

/*
 * Image storage. Files go to TOOTHFAIRY_IMAGE_DIR (default .data/images)
 * under random keys — never patient names — as three files:
 *   <key>.orig          exactly what was received (DICOM stays DICOM)
 *   <key>.preview.png   for viewing, longest side up to 2400 px
 *   <key>.thumb.jpg     320 px
 * Production needs this on encrypted, backed-up storage (or swapped for an
 * object store behind the same three functions).
 */

export const MAX_UPLOAD_BYTES = 150 * 1024 * 1024;

export function imageDir() {
  return process.env.TOOTHFAIRY_IMAGE_DIR ?? path.join(process.cwd(), ".data", "images");
}

const fileFor = (key: string, variant: "orig" | "preview" | "thumb") => path.join(/*turbopackIgnore: true*/ imageDir(), key.slice(0, 2), `${key}.${variant === "orig" ? "orig" : variant === "preview" ? "preview.png" : "thumb.jpg"}`);

export async function readImageFile(key: string, variant: "orig" | "preview" | "thumb") {
  return fs.readFile(/*turbopackIgnore: true*/ fileFor(key, variant)); // runtime data dir, not a source file
}

export type ProcessedImage = {
  format: "jpeg" | "png" | "tiff" | "webp" | "heif" | "dicom";
  width: number;
  height: number;
  preview: Buffer;
  thumb: Buffer;
  mmPerPixel: number | null;
  dicom: Record<string, string> | null;
  takenOn: string | null; // from DICOM study date
};

export class ImageError extends Error {}

function sniff(b: Uint8Array): ProcessedImage["format"] | null {
  if (isDicom(b)) return "dicom";
  if (b[0] === 0xff && b[1] === 0xd8) return "jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if ((b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a) || (b[0] === 0x4d && b[1] === 0x4d && b[3] === 0x2a)) return "tiff";
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45) return "webp";
  if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return "heif"; // ftyp box (HEIC from phones)
  return null;
}

/** Decode anything we accept into a preview + thumbnail. */
export async function processImage(bytes: Uint8Array): Promise<ProcessedImage> {
  const format = sniff(bytes);
  if (!format) throw new ImageError("That isn't an image Toothfairy can read (JPEG, PNG, TIFF, WebP, HEIC or DICOM)");
  let img: Sharp;
  let mmPerPixel: number | null = null;
  let dicom: Record<string, string> | null = null;
  let takenOn: string | null = null;
  try {
    if (format === "dicom") {
      const d = parseDicom(bytes);
      if (d.frames > 1) throw new ImageError("Multi-frame DICOM (CBCT volumes) can't be shown yet; export a single slice or a screenshot");
      img = d.encapsulated ? sharp(Buffer.from(d.pixels)).grayscale() : sharp(Buffer.from(toGray8(d)), { raw: { width: d.columns, height: d.rows, channels: 1 } });
      mmPerPixel = d.pixelSpacingMm;
      dicom = d.meta;
      const sd = d.meta.studyDate;
      if (sd && /^\d{8}$/.test(sd)) takenOn = `${sd.slice(0, 4)}-${sd.slice(4, 6)}-${sd.slice(6, 8)}`;
    } else {
      img = sharp(Buffer.from(bytes), { failOn: "error" }).rotate(); // respect phone EXIF orientation
    }
    const base = await img.png().toBuffer({ resolveWithObject: true });
    const { width, height } = base.info;
    const preview = await sharp(base.data).resize({ width: 2400, height: 2400, fit: "inside", withoutEnlargement: true }).png({ compressionLevel: 8 }).toBuffer();
    const thumb = await sharp(base.data).resize({ width: 320, height: 320, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
    return { format, width, height, preview, thumb, mmPerPixel, dicom, takenOn };
  } catch (e) {
    if (e instanceof DicomError || e instanceof ImageError) throw new ImageError(e.message);
    throw new ImageError(`The image couldn't be read (${e instanceof Error ? e.message.split("\n")[0] : "unknown error"})`);
  }
}

async function writeFiles(key: string, original: Uint8Array, p: ProcessedImage) {
  await fs.mkdir(/*turbopackIgnore: true*/ path.dirname(fileFor(key, "orig")), { recursive: true });
  await Promise.all([
    fs.writeFile(/*turbopackIgnore: true*/ fileFor(key, "orig"), original),
    fs.writeFile(/*turbopackIgnore: true*/ fileFor(key, "preview"), p.preview),
    fs.writeFile(/*turbopackIgnore: true*/ fileFor(key, "thumb"), p.thumb),
  ]);
}

export type StoreInput = {
  practiceId: number;
  patientId: number;
  bytes: Uint8Array;
  kind?: (typeof s.imageKind.enumValues)[number];
  teeth?: string[];
  takenOn?: string | null;
  description?: string | null;
  mountId?: number | null;
  slot?: string | null;
  source: string;
  createdBy: number | null;
  today: string;
};

/**
 * Save an image for a patient. Putting it in a mount slot takes the slot's
 * film type and teeth; whatever was in that slot moves out of the mount (kept).
 */
export async function storeImage(db: AnyDb, input: StoreInput) {
  if (input.bytes.length > MAX_UPLOAD_BYTES) throw new ImageError("That file is over 150 MB");
  const [patient] = await db.select({ id: s.patients.id }).from(s.patients).where(and(eq(s.patients.practiceId, input.practiceId), eq(s.patients.id, input.patientId)));
  if (!patient) throw new ImageError("Patient not found");
  let kind = input.kind ?? "other";
  let teeth = input.teeth ?? [];
  let takenOn = input.takenOn ?? null;
  if (input.mountId) {
    const [mount] = await db.select().from(s.imageMounts).where(and(eq(s.imageMounts.practiceId, input.practiceId), eq(s.imageMounts.id, input.mountId), eq(s.imageMounts.patientId, input.patientId)));
    if (!mount) throw new ImageError("Mount not found");
    const slot = slotOf(mount.template, input.slot);
    if (!slot) throw new ImageError("That slot isn't part of this mount");
    kind = slot.kind;
    teeth = slot.teeth;
    takenOn = takenOn ?? mount.takenOn;
  }
  const p = await processImage(input.bytes);
  const key = randomBytes(16).toString("hex");
  await writeFiles(key, input.bytes, p);
  if (input.mountId && input.slot) {
    await db.update(s.images).set({ mountId: null, slot: null }).where(and(eq(s.images.mountId, input.mountId), eq(s.images.slot, input.slot)));
  }
  const [row] = await db
    .insert(s.images)
    .values({
      practiceId: input.practiceId,
      patientId: input.patientId,
      kind,
      teeth,
      takenOn: takenOn ?? p.takenOn ?? input.today,
      description: input.description ?? null,
      mountId: input.mountId ?? null,
      slot: input.mountId ? input.slot : null,
      format: p.format,
      width: p.width,
      height: p.height,
      sizeBytes: input.bytes.length,
      sha256: createHash("sha256").update(input.bytes).digest("hex"),
      storageKey: key,
      mmPerPixel: p.mmPerPixel != null ? String(p.mmPerPixel) : null,
      dicom: p.dicom,
      source: input.source,
      createdBy: input.createdBy,
    })
    .returning({ id: s.images.id });
  return { id: row.id, format: p.format, width: p.width, height: p.height };
}
