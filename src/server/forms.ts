import "server-only";
import { and, asc, desc, eq } from "drizzle-orm";
import { schema as s } from "@/db";
import { activeTemplates, patientSnapshot } from "@/db/forms";
import { changedSince, chartChanges } from "@/lib/forms";
import type { Ctx } from "@/lib/session";

export async function patientForms(ctx: Ctx, patientId: number) {
  const [patient] = await ctx.db.select().from(s.patients).where(and(eq(s.patients.practiceId, ctx.practiceId), eq(s.patients.id, patientId)));
  const [templates, packets, subs] = await Promise.all([
    activeTemplates(ctx.db, ctx.practiceId),
    ctx.db.select().from(s.formPackets).where(and(eq(s.formPackets.practiceId, ctx.practiceId), eq(s.formPackets.patientId, patientId))).orderBy(desc(s.formPackets.createdAt)).limit(20),
    ctx.db
      .select({ sub: s.formSubmissions, reviewer: s.users.name })
      .from(s.formSubmissions)
      .leftJoin(s.users, eq(s.users.id, s.formSubmissions.reviewedBy))
      .where(and(eq(s.formSubmissions.practiceId, ctx.practiceId), eq(s.formSubmissions.patientId, patientId)))
      .orderBy(asc(s.formSubmissions.createdAt), asc(s.formSubmissions.id)),
  ]);
  const snap = patient ? patientSnapshot(patient) : {};
  // walk oldest -> newest so each submission can be compared with the one before it
  const lastByKey = new Map<string, (typeof subs)[number]["sub"]>();
  const submissions = subs.map(({ sub, reviewer }) => {
    const prev = lastByKey.get(sub.templateKey) ?? null;
    lastByKey.set(sub.templateKey, sub);
    return {
      id: sub.id,
      templateName: sub.templateName,
      templateKey: sub.templateKey,
      templateVersion: sub.templateVersion,
      fields: sub.fields,
      answers: sub.answers,
      signature: sub.signature,
      signedName: sub.signedName,
      signedAt: sub.signedAt?.toISOString() ?? null,
      contentHash: sub.contentHash,
      createdAt: sub.createdAt.toISOString(),
      reviewedAt: sub.reviewedAt?.toISOString() ?? null,
      reviewer,
      applied: !!sub.appliedAt,
      previousAt: prev?.createdAt.toISOString() ?? null,
      changed: [...changedSince(sub.fields, prev?.answers ?? null, sub.answers)],
      chartChanges: chartChanges(sub.fields, sub.answers, snap),
    };
  });
  return {
    templates: templates.map((t) => ({ id: t.id, name: t.name, newPatient: t.newPatient })),
    packets: packets.map((p) => ({ id: p.id, status: p.status, sentVia: p.sentVia, count: p.templateIds.length, createdAt: p.createdAt.toISOString(), expiresAt: p.expiresAt.toISOString(), completedAt: p.completedAt?.toISOString() ?? null, openedAt: p.openedAt?.toISOString() ?? null })),
    submissions: submissions.reverse(), // newest first
  };
}

export type PatientForms = Awaited<ReturnType<typeof patientForms>>;

/** When the medical history was last filled in (for the patient header). */
export async function lastMedicalHistory(ctx: Ctx, patientId: number) {
  const [r] = await ctx.db
    .select({ at: s.formSubmissions.createdAt, reviewedAt: s.formSubmissions.reviewedAt })
    .from(s.formSubmissions)
    .where(and(eq(s.formSubmissions.practiceId, ctx.practiceId), eq(s.formSubmissions.patientId, patientId), eq(s.formSubmissions.templateKey, "medical")))
    .orderBy(desc(s.formSubmissions.createdAt))
    .limit(1);
  return r ?? null;
}

export async function formTemplatesForSetup(ctx: Ctx) {
  await activeTemplates(ctx.db, ctx.practiceId);
  return ctx.db.select().from(s.formTemplates).where(eq(s.formTemplates.practiceId, ctx.practiceId)).orderBy(asc(s.formTemplates.sort), asc(s.formTemplates.id));
}
