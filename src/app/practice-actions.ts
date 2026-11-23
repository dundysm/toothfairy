"use server";

import { and, eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { schema as s } from "@/db";
import { npiValid } from "@/lib/claim-check";
import { deaValid } from "@/lib/rx";
import { audit, requirePermission } from "@/lib/session";

export type PracticeState = { ok: boolean; error?: string } | null;

const opt = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || null);

function fail(e: unknown): PracticeState {
  unstable_rethrow(e);
  if (e instanceof z.ZodError) return { ok: false, error: e.issues[0].message };
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

export async function updatePractice(_prev: PracticeState, form: FormData): Promise<PracticeState> {
  try {
    const ctx = await requirePermission("practice.manage");
    const v = z
      .object({
        name: z.string().trim().min(2, "Practice name is required").max(120),
        billingName: opt(120),
        taxId: opt(20).refine((t) => !t || /^\d{9}$/.test(t.replace(/\D/g, "")), "Tax ID must be 9 digits"),
        npi: opt(10).refine((n) => !n || npiValid(n), "That isn't a valid NPI (check the digits)"),
        address1: opt(120),
        city: opt(60),
        state: opt(2),
        zip: opt(10),
        phone: opt(30),
        submitterId: opt(30),
      })
      .parse(Object.fromEntries(form));
    await ctx.db
      .update(s.practices)
      .set({ ...v, taxId: v.taxId ? v.taxId.replace(/\D/g, "") : null, state: v.state?.toUpperCase() ?? null })
      .where(eq(s.practices.id, ctx.practiceId));
    await audit(ctx, "update", "practice", ctx.practiceId, { fields: Object.keys(v) });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function updateProvider(_prev: PracticeState, form: FormData): Promise<PracticeState> {
  try {
    const ctx = await requirePermission("practice.manage");
    const v = z
      .object({
        id: z.coerce.number().int().positive(),
        firstName: z.string().trim().min(1).max(60),
        lastName: z.string().trim().min(1).max(60),
        abbr: z.string().trim().min(1).max(8),
        npi: opt(10).refine((n) => !n || npiValid(n), "That isn't a valid NPI (check the digits)"),
        dea: opt(9).transform((d) => d?.toUpperCase() ?? null),
        license: opt(40),
      })
      .refine((p) => !p.dea || deaValid(p.dea, p.lastName), { message: "That DEA number doesn't check out (two letters, the second your last initial, then seven digits)" })
      .parse(Object.fromEntries(form));
    const res = await ctx.db
      .update(s.providers)
      .set({ firstName: v.firstName, lastName: v.lastName, abbr: v.abbr, npi: v.npi, dea: v.dea, license: v.license })
      .where(and(eq(s.providers.practiceId, ctx.practiceId), eq(s.providers.id, v.id)))
      .returning({ id: s.providers.id });
    if (!res.length) throw new Error("Provider not found");
    await audit(ctx, "update", "provider", v.id, { npi: v.npi, dea: v.dea ? "set" : null, license: v.license });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
