import { createHash, createHmac } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { and, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "../db/schema";
import { currentPatient, isImageFile, renderArgs, verifyTicket } from "../../bridge/toothfairy-bridge.mjs";

/* Sign a ticket exactly the way the server action does. */
function sign(body: object, token: string) {
  const payload = Buffer.from(JSON.stringify(body)).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  return { payload, sig: createHmac("sha256", Buffer.from(tokenHash, "hex")).update(payload).digest("hex") };
}

const patient = { id: 7, chartNo: "1007", firstName: "Lena", lastName: "Garcia", birthDate: "1998-03-25", sex: "F" };
const token = "tfb_" + "a".repeat(32);

describe("bridge agent", () => {
  it("accepts a fresh ticket signed for its token", () => {
    const t = sign({ v: 1, device: 3, exp: Math.floor(Date.now() / 1000) + 60, nonce: "n1", patient }, token);
    const r = verifyTicket(t, token);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.body.patient.chartNo).toBe("1007");
  });

  it("refuses other tokens, tampering and expired tickets", () => {
    const t = sign({ v: 1, device: 3, exp: Math.floor(Date.now() / 1000) + 60, nonce: "n1", patient }, token);
    expect(verifyTicket(t, "tfb_" + "b".repeat(32))).toEqual({ ok: false, error: "This request wasn't signed for this computer" });
    const forged = { ...t, payload: Buffer.from(JSON.stringify({ v: 1, exp: 9e9, nonce: "x", patient: { ...patient, id: 1 } })).toString("base64url") };
    expect(verifyTicket(forged, token).ok).toBe(false);
    const old = sign({ v: 1, device: 3, exp: Math.floor(Date.now() / 1000) - 1, nonce: "n2", patient }, token);
    expect(verifyTicket(old, token)).toEqual({ ok: false, error: "This request has expired; click again" });
    expect(verifyTicket({ payload: "x", sig: "nothex" }, token).ok).toBe(false);
    expect(verifyTicket(null, token).ok).toBe(false);
  });

  it("fills argument templates safely", () => {
    expect(renderArgs(["/P:{chartNo}", "{lastName}, {firstName}", "{birthDate:YYYYMMDD}", "{birthDate:MM/DD/YYYY}", "{nope}"], patient)).toEqual(["/P:1007", "Garcia, Lena", "19980325", "03/25/1998", ""]);
    expect(renderArgs(["{lastName}"], { ...patient, lastName: 'O"Neil\n&del' })).toEqual(["ONeil&del"]); // quotes and control characters stripped; no shell is used
  });

  it("only uploads recognized images, to a recently opened patient", () => {
    expect(["a.dcm", "B.JPG", "c.tiff", "d.png"].every(isImageFile)).toBe(true);
    expect(["notes.txt", "thumbs.db", "x.exe"].some(isImageFile)).toBe(false);
    const now = Date.now();
    expect(currentPatient({ current: { patient, at: now - 60_000 } }, now, 240)?.id).toBe(7);
    expect(currentPatient({ current: { patient, at: now - 5 * 3600_000 } }, now, 240)).toBe(null);
    expect(currentPatient({ current: null }, now, 240)).toBe(null);
  });
});

describe("image store", () => {
  let dir: string;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tf-images-"));
    process.env.TOOTHFAIRY_IMAGE_DIR = dir;
  });
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    delete process.env.TOOTHFAIRY_IMAGE_DIR;
  });

  it("stores photos and DICOM, fills mount slots, and refuses non-images", async () => {
    const { storeImage, readImageFile, ImageError } = await import("../db/image-store");
    const db = drizzle(new PGlite(), { schema });
    await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
    const [practice] = await db.insert(schema.practices).values({ name: "P" }).returning();
    const [pt] = await db.insert(schema.patients).values({ practiceId: practice.id, chartNo: "1", firstName: "A", lastName: "B" }).returning();
    const base = { practiceId: practice.id, patientId: pt.id, source: "upload", createdBy: null, today: "2026-11-22" };

    // a phone photo, larger than the preview size
    const photo = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: { r: 200, g: 120, b: 120 } } }).jpeg().toBuffer();
    const p = await storeImage(db, { ...base, bytes: new Uint8Array(photo), kind: "intraoral_photo" });
    expect(p).toMatchObject({ format: "jpeg", width: 3000, height: 2000 });
    const [row] = await db.select().from(schema.images).where(eq(schema.images.id, p.id));
    expect(row.sha256).toBe(createHash("sha256").update(photo).digest("hex"));
    expect((await readImageFile(row.storageKey, "orig")).equals(photo)).toBe(true);
    const prev = await sharp(await readImageFile(row.storageKey, "preview")).metadata();
    expect(prev.width).toBe(2400);
    const thumb = await sharp(await readImageFile(row.storageKey, "thumb")).metadata();
    expect(thumb.width).toBe(320);

    // a full-mouth series: a film dropped in a slot takes the slot's type and teeth; replacing it keeps the old one
    const [mount] = await db.insert(schema.imageMounts).values({ practiceId: practice.id, patientId: pt.id, template: "fmx18", takenOn: "2026-11-15" }).returning();
    const xray = await sharp({ create: { width: 300, height: 400, channels: 3, background: { r: 90, g: 90, b: 90 } } }).grayscale().png().toBuffer();
    const first = await storeImage(db, { ...base, bytes: new Uint8Array(xray), mountId: mount.id, slot: "ur-molar" });
    const [f] = await db.select().from(schema.images).where(eq(schema.images.id, first.id));
    expect([f.kind, f.teeth, f.takenOn, f.slot]).toEqual(["periapical", ["1", "2", "3"], "2026-11-15", "ur-molar"]);
    const retake = await storeImage(db, { ...base, bytes: new Uint8Array(xray), mountId: mount.id, slot: "ur-molar" });
    const inSlot = await db.select().from(schema.images).where(and(eq(schema.images.mountId, mount.id), eq(schema.images.slot, "ur-molar")));
    expect(inSlot.map((i) => i.id)).toEqual([retake.id]);
    const kept = await db.select().from(schema.images).where(and(eq(schema.images.id, first.id), isNull(schema.images.mountId)));
    expect(kept).toHaveLength(1);
    await expect(storeImage(db, { ...base, bytes: new Uint8Array(xray), mountId: mount.id, slot: "nope" })).rejects.toThrow(/slot/);

    // DICOM keeps its original bytes, pixel spacing and study date
    const dcm = fs.readFileSync(path.join(process.cwd(), "src", "lib", "__fixtures__", "tiny.dcm"));
    const d = await storeImage(db, { ...base, bytes: new Uint8Array(dcm), kind: "periapical" });
    const [drow] = await db.select().from(schema.images).where(eq(schema.images.id, d.id));
    expect([drow.format, drow.width, drow.height, drow.mmPerPixel, drow.takenOn]).toEqual(["dicom", 3, 2, "0.025", "2026-11-15"]);
    expect(drow.dicom).toMatchObject({ patientId: "DX5001" });

    await expect(storeImage(db, { ...base, bytes: new TextEncoder().encode("not an image at all") })).rejects.toThrow(ImageError);
  }, 60_000);
});
