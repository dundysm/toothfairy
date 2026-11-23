import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { and, desc, eq, isNull } from "drizzle-orm";
import sharp from "sharp";
import * as s from "./schema";
import type { AnyDb } from "./recall-setup";
import { DOC_CATEGORIES, detectDocument, MAX_DOC_BYTES, titleFromFilename, type DocCategory } from "../lib/documents";

/*
 * Document storage. Files go to TOOTHFAIRY_DOC_DIR (default .data/documents)
 * under random keys, never patient names:
 *   <key>.bin           exactly what was uploaded
 *   <key>.preview.png   images only: for viewing (TIFF and HEIC converted)
 *   <key>.thumb.jpg     images only: 320 px
 * Production needs this on encrypted, backed-up storage, like images.
 */

export class DocumentError extends Error {}

export function docDir() {
  return process.env.TOOTHFAIRY_DOC_DIR ?? path.join(process.cwd(), ".data", "documents");
}

type Variant = "bin" | "preview" | "thumb";
const fileFor = (key: string, v: Variant) => path.join(/*turbopackIgnore: true*/ docDir(), key.slice(0, 2), `${key}.${v === "bin" ? "bin" : v === "preview" ? "preview.png" : "thumb.jpg"}`);

export async function readDocFile(key: string, v: Variant) {
  return fs.readFile(/*turbopackIgnore: true*/ fileFor(key, v)); // runtime data dir, not a source file
}

export type DocInput = {
  practiceId: number;
  patientId: number;
  bytes: Uint8Array;
  filename: string;
  category: DocCategory;
  title?: string | null;
  documentDate: string;
  note?: string | null;
  claimId?: number | null;
  referralId?: number | null;
  createdBy: number | null;
  today: string;
};

/** A claim or referral a document is linked to must be this patient's. */
async function checkLinks(db: AnyDb, practiceId: number, patientId: number, claimId: number | null | undefined, referralId: number | null | undefined) {
  if (claimId) {
    const [c] = await db.select({ id: s.claims.id }).from(s.claims).where(and(eq(s.claims.practiceId, practiceId), eq(s.claims.id, claimId), eq(s.claims.patientId, patientId)));
    if (!c) throw new DocumentError("That claim isn't this patient's");
  }
  if (referralId) {
    const [r] = await db.select({ id: s.referrals.id }).from(s.referrals).where(and(eq(s.referrals.practiceId, practiceId), eq(s.referrals.id, referralId), eq(s.referrals.patientId, patientId)));
    if (!r) throw new DocumentError("That referral isn't this patient's");
  }
}

/** Check, store and record one uploaded file. */
export async function storeDocument(db: AnyDb, input: DocInput) {
  if (input.bytes.length > MAX_DOC_BYTES) throw new DocumentError("That file is over 25 MB");
  if (!input.bytes.length) throw new DocumentError("That file is empty");
  if (!(input.category in DOC_CATEGORIES)) throw new DocumentError("Unknown category");
  if (input.documentDate > input.today) throw new DocumentError("The document date can't be in the future");
  const [patient] = await db.select({ id: s.patients.id }).from(s.patients).where(and(eq(s.patients.practiceId, input.practiceId), eq(s.patients.id, input.patientId)));
  if (!patient) throw new DocumentError("Patient not found");
  await checkLinks(db, input.practiceId, input.patientId, input.claimId, input.referralId);
  const t = detectDocument(input.bytes, input.filename);
  if (!t) throw new DocumentError("Only PDF, images (JPEG, PNG, GIF, WebP, TIFF, HEIC), Word, Excel, and plain text or CSV files can be kept");

  const key = randomBytes(16).toString("hex");
  await fs.mkdir(/*turbopackIgnore: true*/ path.dirname(fileFor(key, "bin")), { recursive: true });
  await fs.writeFile(/*turbopackIgnore: true*/ fileFor(key, "bin"), input.bytes);
  let hasPreview = false;
  if (t.kind === "image") {
    // a preview we can show for every image; if the format can't be decoded here (some HEIC), it's download-only
    try {
      const base = sharp(Buffer.from(input.bytes), { failOn: "error", pages: 1 }).rotate();
      const preview = await base.clone().resize({ width: 2400, height: 2400, fit: "inside", withoutEnlargement: true }).png({ compressionLevel: 8 }).toBuffer();
      const thumb = await sharp(preview).resize({ width: 320, height: 320, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
      await Promise.all([fs.writeFile(/*turbopackIgnore: true*/ fileFor(key, "preview"), preview), fs.writeFile(/*turbopackIgnore: true*/ fileFor(key, "thumb"), thumb)]);
      hasPreview = true;
    } catch {
      hasPreview = false;
    }
  }
  const [row] = await db
    .insert(s.documents)
    .values({
      practiceId: input.practiceId,
      patientId: input.patientId,
      category: input.category,
      title: (input.title?.trim() || titleFromFilename(input.filename)).slice(0, 120),
      filename: input.filename.slice(0, 200),
      kind: t.kind,
      mimeType: t.mime,
      sizeBytes: input.bytes.length,
      sha256: createHash("sha256").update(input.bytes).digest("hex"),
      storageKey: key,
      hasPreview,
      documentDate: input.documentDate,
      note: input.note?.trim() || null,
      claimId: input.claimId ?? null,
      referralId: input.referralId ?? null,
      createdBy: input.createdBy,
    })
    .returning({ id: s.documents.id, title: s.documents.title });
  return row;
}

/** A patient's documents (or one claim's / referral's), newest document date first. */
export function listDocuments(db: AnyDb, practiceId: number, f: { patientId?: number; claimId?: number; referralId?: number; includeArchived?: boolean }) {
  const where = [eq(s.documents.practiceId, practiceId)];
  if (f.patientId) where.push(eq(s.documents.patientId, f.patientId));
  if (f.claimId) where.push(eq(s.documents.claimId, f.claimId));
  if (f.referralId) where.push(eq(s.documents.referralId, f.referralId));
  if (!f.includeArchived) where.push(isNull(s.documents.archivedAt));
  return db
    .select({
      id: s.documents.id,
      patientId: s.documents.patientId,
      category: s.documents.category,
      title: s.documents.title,
      filename: s.documents.filename,
      kind: s.documents.kind,
      mimeType: s.documents.mimeType,
      sizeBytes: s.documents.sizeBytes,
      hasPreview: s.documents.hasPreview,
      documentDate: s.documents.documentDate,
      note: s.documents.note,
      claimId: s.documents.claimId,
      referralId: s.documents.referralId,
      archivedAt: s.documents.archivedAt,
      archiveReason: s.documents.archiveReason,
      createdAt: s.documents.createdAt,
      createdByName: s.users.name,
    })
    .from(s.documents)
    .leftJoin(s.users, eq(s.users.id, s.documents.createdBy))
    .where(and(...where))
    .orderBy(desc(s.documents.documentDate), desc(s.documents.id));
}
export type DocRow = Awaited<ReturnType<typeof listDocuments>>[number];

export async function getDocument(db: AnyDb, practiceId: number, id: number) {
  const [d] = await db.select().from(s.documents).where(and(eq(s.documents.practiceId, practiceId), eq(s.documents.id, id)));
  return d ?? null;
}

/** Rename, recategorize, redate, or link to a claim or referral. */
export async function updateDocument(db: AnyDb, practiceId: number, id: number, v: { title: string; category: DocCategory; documentDate: string; note: string | null; claimId: number | null; referralId: number | null }, today: string) {
  const d = await getDocument(db, practiceId, id);
  if (!d) throw new DocumentError("Document not found");
  if (v.documentDate > today) throw new DocumentError("The document date can't be in the future");
  await checkLinks(db, practiceId, d.patientId, v.claimId, v.referralId);
  await db.update(s.documents).set({ ...v, title: v.title.trim() || d.title }).where(eq(s.documents.id, id));
}

/** Documents are never deleted (records retention); archiving hides them. */
export async function archiveDocument(db: AnyDb, practiceId: number, userId: number | null, id: number, reason: string | null) {
  const [row] = await db
    .update(s.documents)
    .set({ archivedAt: new Date(), archivedBy: userId, archiveReason: reason })
    .where(and(eq(s.documents.practiceId, practiceId), eq(s.documents.id, id), isNull(s.documents.archivedAt)))
    .returning({ id: s.documents.id });
  if (!row) throw new DocumentError("Document not found, or already archived");
}

export async function restoreDocument(db: AnyDb, practiceId: number, id: number) {
  await db.update(s.documents).set({ archivedAt: null, archivedBy: null, archiveReason: null }).where(and(eq(s.documents.practiceId, practiceId), eq(s.documents.id, id)));
}
