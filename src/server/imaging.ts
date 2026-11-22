import "server-only";
import { and, asc, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { schema as s } from "@/db";
import type { Ctx } from "@/lib/session";

export async function patientImaging(ctx: Ctx, patientId: number) {
  const [mounts, imgs, archived] = await Promise.all([
    ctx.db
      .select()
      .from(s.imageMounts)
      .where(and(eq(s.imageMounts.practiceId, ctx.practiceId), eq(s.imageMounts.patientId, patientId)))
      .orderBy(desc(s.imageMounts.takenOn), desc(s.imageMounts.id)),
    ctx.db
      .select({ img: s.images, byName: s.users.name })
      .from(s.images)
      .leftJoin(s.users, eq(s.users.id, s.images.createdBy))
      .where(and(eq(s.images.practiceId, ctx.practiceId), eq(s.images.patientId, patientId), isNull(s.images.archivedAt)))
      .orderBy(desc(s.images.takenOn), asc(s.images.id)),
    ctx.db
      .select({ img: s.images, byName: s.users.name })
      .from(s.images)
      .leftJoin(s.users, eq(s.users.id, s.images.archivedBy))
      .where(and(eq(s.images.practiceId, ctx.practiceId), eq(s.images.patientId, patientId), isNotNull(s.images.archivedAt)))
      .orderBy(desc(s.images.archivedAt)),
  ]);
  const row = (r: (typeof imgs)[number]) => ({
    id: r.img.id,
    kind: r.img.kind,
    teeth: r.img.teeth,
    takenOn: r.img.takenOn,
    description: r.img.description,
    mountId: r.img.mountId,
    slot: r.img.slot,
    format: r.img.format,
    width: r.img.width,
    height: r.img.height,
    sizeBytes: r.img.sizeBytes,
    mmPerPixel: r.img.mmPerPixel ? Number(r.img.mmPerPixel) : null,
    dicom: r.img.dicom,
    source: r.img.source,
    byName: r.byName,
    archiveReason: r.img.archiveReason,
  });
  return {
    mounts: mounts.map((m) => ({ id: m.id, template: m.template, takenOn: m.takenOn, note: m.note })),
    images: imgs.map(row),
    archived: archived.map(row),
  };
}

export type PatientImaging = Awaited<ReturnType<typeof patientImaging>>;
export type ImageRow = PatientImaging["images"][number];

export function listBridgeDevices(ctx: Ctx) {
  return ctx.db
    .select({ id: s.bridgeDevices.id, name: s.bridgeDevices.name, createdAt: s.bridgeDevices.createdAt, lastSeenAt: s.bridgeDevices.lastSeenAt, revokedAt: s.bridgeDevices.revokedAt })
    .from(s.bridgeDevices)
    .where(eq(s.bridgeDevices.practiceId, ctx.practiceId))
    .orderBy(asc(s.bridgeDevices.revokedAt), asc(s.bridgeDevices.name));
}

/** How many active images a patient has (for the tab label). */
export async function imageCount(ctx: Ctx, patientId: number) {
  const [r] = await ctx.db
    .select({ n: sql<number>`count(*)::int` })
    .from(s.images)
    .where(and(eq(s.images.practiceId, ctx.practiceId), eq(s.images.patientId, patientId), isNull(s.images.archivedAt)));
  return r.n;
}
