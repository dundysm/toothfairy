"use server";

import { and, eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { schema as s } from "@/db";
import { markPrinted, reviewRx, voidRx, writeRx } from "@/db/rx";
import type { RxIssue } from "@/lib/rx";
import { RX_CATEGORIES } from "@/lib/rx";
import { audit, getContext, requirePermission } from "@/lib/session";

export type RxResult = { ok: true; id?: number } | { ok: false; error: string; review?: RxIssue[] };

function fail(e: unknown): RxResult {
  unstable_rethrow(e);
  if (e instanceof z.ZodError) return { ok: false, error: e.issues[0].message };
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

const id = z.number().int().positive();
const schedule = z.enum(["II", "III", "IV", "V"]).nullable();
const optText = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);

const rxInput = z.object({
  patientId: id,
  providerId: id,
  templateId: id.nullable(),
  drug: z.string().trim().min(1, "Name the drug").max(120),
  strength: optText(60),
  form: optText(60),
  quantity: z.number().int().min(1, "Give a quantity to dispense").max(999),
  sig: z.string().trim().min(1, "Write the directions (sig)").max(500),
  refills: z.number().int().min(0).max(11),
  schedule,
  dispenseAsWritten: z.boolean(),
  note: optText(300),
});

/** Live checks while the prescription is being written. */
export async function reviewPrescription(input: z.input<typeof rxInput>): Promise<RxIssue[]> {
  const ctx = await getContext();
  if (!ctx.can("rx.write")) return [];
  const v = rxInput.safeParse(input);
  if (!v.success) return [];
  return reviewRx(ctx.db, ctx.practiceId, v.data, ctx.today);
}

/** Write it. Warnings come back for review until the prescriber accepts each one. */
export async function writePrescription(input: z.input<typeof rxInput>, accepted: string[]): Promise<RxResult> {
  try {
    const ctx = await requirePermission("rx.write");
    const v = rxInput.parse(input);
    const r = await writeRx(ctx.db, ctx.practiceId, ctx.user.id, v, z.array(z.string()).max(20).parse(accepted), ctx.today);
    if ("review" in r) return { ok: false, error: "Review the warnings before writing it", review: r.review };
    await audit(ctx, "create", "prescription", r.id, { patientId: v.patientId, drug: v.drug, strength: v.strength, quantity: v.quantity, schedule: v.schedule, warnings: accepted });
    refresh();
    return { ok: true, id: r.id };
  } catch (e) {
    return fail(e);
  }
}

export async function voidPrescription(rxId: number, reason: string): Promise<RxResult> {
  try {
    const ctx = await requirePermission("rx.write");
    const r = z.string().trim().min(1, "Say why it's being voided").max(300).parse(reason);
    await voidRx(ctx.db, ctx.practiceId, ctx.user.id, id.parse(rxId), r);
    await audit(ctx, "void", "prescription", rxId, { reason: r });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Count a print (the pad shows "reprint" after the first). */
export async function prescriptionPrinted(rxId: number): Promise<void> {
  const ctx = await getContext();
  if (!ctx.can("chart.view")) return;
  const [r] = await ctx.db.select({ id: s.prescriptions.id }).from(s.prescriptions).where(and(eq(s.prescriptions.practiceId, ctx.practiceId), eq(s.prescriptions.id, id.parse(rxId))));
  if (!r) return;
  await markPrinted(ctx.db, r.id);
  await audit(ctx, "print", "prescription", r.id);
}

// ---------------------------------------------------------------- Rx list

const templateInput = z.object({
  category: z.enum(RX_CATEGORIES as [string, ...string[]]),
  drug: z.string().trim().min(1, "Name the drug").max(120),
  strength: optText(60),
  form: optText(60),
  quantity: z.number().int().min(1, "Give a quantity").max(999),
  sig: z.string().trim().min(1, "Write the directions").max(500),
  refills: z.number().int().min(0).max(11),
  schedule,
  dispenseAsWritten: z.boolean(),
  note: optText(300),
  active: z.boolean(),
});

export async function saveRxTemplate(templateId: number | null, input: z.input<typeof templateInput>): Promise<RxResult> {
  try {
    const ctx = await requirePermission("templates.manage");
    const v = templateInput.parse(input);
    if (v.schedule === "II" && v.refills > 0) throw new Error("Schedule II prescriptions can't have refills");
    if (v.schedule && v.refills > 5) throw new Error(`Schedule ${v.schedule} allows at most 5 refills`);
    if (templateId) {
      const [row] = await ctx.db.update(s.rxTemplates).set(v).where(and(eq(s.rxTemplates.practiceId, ctx.practiceId), eq(s.rxTemplates.id, id.parse(templateId)))).returning({ id: s.rxTemplates.id });
      if (!row) throw new Error("Not found");
      await audit(ctx, "update", "rx_template", row.id, v);
      refresh();
      return { ok: true, id: row.id };
    }
    const [row] = await ctx.db.insert(s.rxTemplates).values({ ...v, practiceId: ctx.practiceId, sort: 1000 }).returning({ id: s.rxTemplates.id });
    await audit(ctx, "create", "rx_template", row.id, v);
    refresh();
    return { ok: true, id: row.id };
  } catch (e) {
    return fail(e);
  }
}
