import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "./schema";
import { archiveDocument, listDocuments, readDocFile, restoreDocument, storeDocument, updateDocument } from "./doc-store";

const s = schema;
const TODAY = "2026-11-23";
let dir: string;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "tf-docs-"));
  process.env.TOOTHFAIRY_DOC_DIR = dir;
});
afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

async function setup() {
  const db = drizzle(new PGlite(), { schema });
  await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  const [practice] = await db.insert(s.practices).values({ name: "Smile Dental" }).returning();
  const [ann, ben] = await db
    .insert(s.patients)
    .values([
      { practiceId: practice.id, chartNo: "1", firstName: "Ann", lastName: "Lopez" },
      { practiceId: practice.id, chartNo: "2", firstName: "Ben", lastName: "Ortiz" },
    ])
    .returning();
  const [contact] = await db.insert(s.referralContacts).values({ practiceId: practice.id, name: "Dr. Shah" }).returning();
  const [ref] = await db.insert(s.referrals).values({ practiceId: practice.id, patientId: ben.id, contactId: contact.id, reason: "RCT", sentOn: TODAY }).returning();
  return { db, P: practice.id, ann, ben, ref };
}

const pdf = new TextEncoder().encode("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF");

describe("documents", () => {
  it("keeps the file as uploaded, with a preview for images", async () => {
    const { db, P, ann } = await setup();
    const png = new Uint8Array(await sharp({ create: { width: 800, height: 500, channels: 3, background: "#cde" } }).png().toBuffer());
    const a = await storeDocument(db, { practiceId: P, patientId: ann.id, bytes: pdf, filename: "signed_consent.pdf", category: "consent", documentDate: TODAY, createdBy: null, today: TODAY });
    const b = await storeDocument(db, { practiceId: P, patientId: ann.id, bytes: png, filename: "card-front.png", category: "insurance_card", title: "Delta card (front)", documentDate: "2026-11-01", createdBy: null, today: TODAY });
    expect(a.title).toBe("signed consent");
    const rows = await listDocuments(db, P, { patientId: ann.id });
    expect(rows.map((r) => [r.title, r.kind, r.hasPreview])).toEqual([["signed consent", "pdf", false], ["Delta card (front)", "image", true]]);
    const keyed = await db.select().from(s.documents);
    expect(new Uint8Array(await readDocFile(keyed.find((d) => d.id === a.id)!.storageKey, "bin"))).toEqual(pdf);
    const thumb = await sharp(await readDocFile(keyed.find((d) => d.id === b.id)!.storageKey, "thumb")).metadata();
    expect(thumb.width).toBe(320);
  });

  it("refuses files it can't vouch for, future dates, and links to another patient", async () => {
    const { db, P, ann, ref } = await setup();
    const base = { practiceId: P, patientId: ann.id, category: "other" as const, documentDate: TODAY, createdBy: null, today: TODAY };
    await expect(storeDocument(db, { ...base, bytes: new TextEncoder().encode("<html><script>x</script>"), filename: "x.txt" })).rejects.toThrow("Only PDF");
    await expect(storeDocument(db, { ...base, bytes: pdf, filename: "a.pdf", documentDate: "2026-12-01" })).rejects.toThrow("future");
    await expect(storeDocument(db, { ...base, bytes: pdf, filename: "a.pdf", referralId: ref.id })).rejects.toThrow("isn't this patient's");
  });

  it("links to a referral, and archives instead of deleting", async () => {
    const { db, P, ben, ref } = await setup();
    const d = await storeDocument(db, { practiceId: P, patientId: ben.id, bytes: pdf, filename: "report.pdf", category: "referral_report", documentDate: TODAY, referralId: ref.id, createdBy: null, today: TODAY });
    expect((await listDocuments(db, P, { referralId: ref.id })).map((r) => r.id)).toEqual([d.id]);
    await updateDocument(db, P, d.id, { title: "Endo report #19", category: "referral_report", documentDate: TODAY, note: "RCT done", claimId: null, referralId: ref.id }, TODAY);
    await archiveDocument(db, P, null, d.id, "Duplicate");
    expect(await listDocuments(db, P, { patientId: ben.id })).toHaveLength(0);
    expect((await listDocuments(db, P, { patientId: ben.id, includeArchived: true }))[0]).toMatchObject({ title: "Endo report #19", archiveReason: "Duplicate" });
    await expect(archiveDocument(db, P, null, d.id, null)).rejects.toThrow("already archived");
    await restoreDocument(db, P, d.id);
    expect(await listDocuments(db, P, { patientId: ben.id })).toHaveLength(1);
  });
});
