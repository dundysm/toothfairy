"use server";

import { createHmac, randomBytes, createHash } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { schema as s } from "@/db";
import { isISODate } from "@/lib/dates";
import { MOUNT_TEMPLATES } from "@/lib/mounts";
import { isValidTooth } from "@/lib/teeth";
import { audit, requirePermission, type Ctx } from "@/lib/session";

/*
 * Imaging: mounts, image details, archiving, and the bridge to imaging
 * software on operatory computers.
 * - Organizing images: chart.edit. Viewing: chart.view (pages and the image route).
 * - Bridge computers: practice.manage. Launch tickets: chart.view.
 */

export type ImagingResult = { ok: true; id?: number; token?: string; message?: string } | { ok: false; error: string };

const id = z.coerce.number().int().positive();

function fail(e: unknown): ImagingResult {
  unstable_rethrow(e);
  if (e instanceof z.ZodError) return { ok: false, error: e.issues[0].message };
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

async function ownImage(ctx: Ctx, imageId: number) {
  const [img] = await ctx.db.select().from(s.images).where(and(eq(s.images.practiceId, ctx.practiceId), eq(s.images.id, imageId)));
  if (!img) throw new Error("Image not found");
  return img;
}

export async function createMount(patientId: number, template: string, takenOn: string): Promise<ImagingResult> {
  try {
    const ctx = await requirePermission("chart.edit");
    const pid = id.parse(patientId);
    if (!MOUNT_TEMPLATES[template]) throw new Error("Unknown mount type");
    if (!isISODate(takenOn) || takenOn > ctx.today) throw new Error("Pick the date the images were taken");
    const [p] = await ctx.db.select({ id: s.patients.id }).from(s.patients).where(and(eq(s.patients.practiceId, ctx.practiceId), eq(s.patients.id, pid)));
    if (!p) throw new Error("Patient not found");
    const [m] = await ctx.db.insert(s.imageMounts).values({ practiceId: ctx.practiceId, patientId: pid, template, takenOn, createdBy: ctx.user.id }).returning({ id: s.imageMounts.id });
    await audit(ctx, "create", "image_mount", m.id, { patientId: pid, template });
    refresh();
    return { ok: true, id: m.id };
  } catch (e) {
    return fail(e);
  }
}

/** Remove an empty mount (images are never deleted, so only an empty layout can go). */
export async function deleteMount(mountId: number): Promise<ImagingResult> {
  try {
    const ctx = await requirePermission("chart.edit");
    const mid = id.parse(mountId);
    const [m] = await ctx.db.select().from(s.imageMounts).where(and(eq(s.imageMounts.practiceId, ctx.practiceId), eq(s.imageMounts.id, mid)));
    if (!m) throw new Error("Mount not found");
    const [{ n }] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(s.images).where(eq(s.images.mountId, mid));
    if (n) throw new Error("Move or archive the images in this mount first");
    await ctx.db.delete(s.imageMounts).where(eq(s.imageMounts.id, mid));
    await audit(ctx, "delete", "image_mount", mid, { patientId: m.patientId });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

const detailsInput = z.object({
  kind: z.enum(s.imageKind.enumValues),
  teeth: z.array(z.string().trim().toUpperCase()).max(32),
  takenOn: z.string().refine(isISODate, "Pick a date"),
  description: z.string().trim().max(500).nullable(),
});

export async function updateImage(imageId: number, input: z.input<typeof detailsInput>): Promise<ImagingResult> {
  try {
    const ctx = await requirePermission("chart.edit");
    const img = await ownImage(ctx, id.parse(imageId));
    const d = detailsInput.parse(input);
    if (d.takenOn > ctx.today) throw new Error("The date can't be in the future");
    if (d.teeth.some((t) => !isValidTooth(t))) throw new Error("Teeth must be 1-32 or A-T");
    await ctx.db.update(s.images).set({ kind: d.kind, teeth: [...new Set(d.teeth)], takenOn: d.takenOn, description: d.description || null }).where(eq(s.images.id, img.id));
    await audit(ctx, "update", "image", img.id, { patientId: img.patientId, ...d });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Take an image out of its mount (it stays with the patient). */
export async function unmountImage(imageId: number): Promise<ImagingResult> {
  try {
    const ctx = await requirePermission("chart.edit");
    const img = await ownImage(ctx, id.parse(imageId));
    await ctx.db.update(s.images).set({ mountId: null, slot: null }).where(eq(s.images.id, img.id));
    await audit(ctx, "unmount", "image", img.id, { patientId: img.patientId, mountId: img.mountId, slot: img.slot });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Put an existing image into a mount slot (e.g. one that came in from the bridge). */
export async function mountImage(imageId: number, mountId: number, slotKey: string): Promise<ImagingResult> {
  try {
    const ctx = await requirePermission("chart.edit");
    const img = await ownImage(ctx, id.parse(imageId));
    const [m] = await ctx.db.select().from(s.imageMounts).where(and(eq(s.imageMounts.practiceId, ctx.practiceId), eq(s.imageMounts.id, id.parse(mountId))));
    if (!m || m.patientId !== img.patientId) throw new Error("Mount not found for this patient");
    const slot = MOUNT_TEMPLATES[m.template]?.slots.find((x) => x.key === slotKey);
    if (!slot) throw new Error("Unknown slot");
    await ctx.db.update(s.images).set({ mountId: null, slot: null }).where(and(eq(s.images.mountId, m.id), eq(s.images.slot, slot.key)));
    await ctx.db.update(s.images).set({ mountId: m.id, slot: slot.key, kind: slot.kind, teeth: slot.teeth }).where(eq(s.images.id, img.id));
    await audit(ctx, "mount", "image", img.id, { patientId: img.patientId, mountId: m.id, slot: slot.key });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Images are clinical records: archiving hides one (wrong patient, retake) but keeps it, with who and why. */
export async function archiveImage(imageId: number, reason: string): Promise<ImagingResult> {
  try {
    const ctx = await requirePermission("chart.edit");
    const img = await ownImage(ctx, id.parse(imageId));
    const why = z.string().trim().min(3, "Say why (e.g. retake, wrong patient)").max(300).parse(reason);
    if (img.archivedAt) throw new Error("Already archived");
    await ctx.db.update(s.images).set({ archivedAt: new Date(), archivedBy: ctx.user.id, archiveReason: why, mountId: null, slot: null }).where(eq(s.images.id, img.id));
    await audit(ctx, "archive", "image", img.id, { patientId: img.patientId, reason: why });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- bridge computers

export async function createBridgeDevice(name: string): Promise<ImagingResult> {
  try {
    const ctx = await requirePermission("practice.manage");
    const clean = z.string().trim().min(2, "Name the computer (e.g. Op 2)").max(60).parse(name);
    const token = `tfb_${randomBytes(24).toString("base64url")}`;
    const [d] = await ctx.db
      .insert(s.bridgeDevices)
      .values({ practiceId: ctx.practiceId, name: clean, tokenHash: createHash("sha256").update(token).digest("hex"), createdBy: ctx.user.id })
      .returning({ id: s.bridgeDevices.id });
    await audit(ctx, "create", "bridge_device", d.id, { name: clean });
    refresh();
    return { ok: true, id: d.id, token }; // shown once
  } catch (e) {
    return fail(e);
  }
}

export async function revokeBridgeDevice(deviceId: number): Promise<ImagingResult> {
  try {
    const ctx = await requirePermission("practice.manage");
    const did = id.parse(deviceId);
    const res = await ctx.db
      .update(s.bridgeDevices)
      .set({ revokedAt: new Date() })
      .where(and(eq(s.bridgeDevices.practiceId, ctx.practiceId), eq(s.bridgeDevices.id, did), isNull(s.bridgeDevices.revokedAt)))
      .returning({ id: s.bridgeDevices.id });
    if (!res.length) throw new Error("Computer not found");
    await audit(ctx, "revoke", "bridge_device", did);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export type LaunchTicket = { payload: string; sig: string };

/**
 * A short-lived, signed instruction for the bridge agent on this computer:
 * "open the imaging software on this patient". Signed with the device key
 * (SHA-256 of its token) so no other web page can drive the agent.
 */
export async function bridgeLaunchTicket(deviceId: number, patientId: number): Promise<{ ok: true; ticket: LaunchTicket } | { ok: false; error: string }> {
  try {
    const ctx = await requirePermission("chart.view");
    const [dev] = await ctx.db
      .select()
      .from(s.bridgeDevices)
      .where(and(eq(s.bridgeDevices.practiceId, ctx.practiceId), eq(s.bridgeDevices.id, id.parse(deviceId)), isNull(s.bridgeDevices.revokedAt)));
    if (!dev) throw new Error("This computer isn't set up for the imaging bridge (or was removed). Set it up again under Practice → Imaging computers.");
    const [p] = await ctx.db.select().from(s.patients).where(and(eq(s.patients.practiceId, ctx.practiceId), eq(s.patients.id, id.parse(patientId))));
    if (!p) throw new Error("Patient not found");
    const body = {
      v: 1,
      device: dev.id,
      exp: Math.floor(Date.now() / 1000) + 60,
      nonce: randomBytes(12).toString("base64url"),
      patient: { id: p.id, chartNo: p.chartNo, firstName: p.firstName, lastName: p.lastName, birthDate: p.birthDate ?? "", sex: p.sex },
    };
    const payload = Buffer.from(JSON.stringify(body)).toString("base64url");
    const sig = createHmac("sha256", Buffer.from(dev.tokenHash, "hex")).update(payload).digest("hex");
    await audit(ctx, "bridge_launch", "patient", p.id, { device: dev.name });
    return { ok: true, ticket: { payload, sig } };
  } catch (e) {
    unstable_rethrow(e);
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
