"use server";

import { eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { schema as s } from "@/db";
import { audit, requirePermission } from "@/lib/session";

/* Practice settings → Online payments. */

const input = z.object({
  enabled: z.boolean(),
  accountId: z
    .string()
    .trim()
    .refine((v) => !v || /^acct_[A-Za-z0-9]{6,40}$/.test(v), "A Stripe account id looks like acct_1Abc… (leave it empty to use the server's own Stripe account)")
    .transform((v) => v || null),
});

export async function savePaymentSettings(v: z.input<typeof input>): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const ctx = await requirePermission("practice.manage");
    const p = input.parse(v);
    await ctx.db.update(s.practices).set({ onlinePaymentsEnabled: p.enabled, paymentsAccountId: p.accountId }).where(eq(s.practices.id, ctx.practiceId));
    await audit(ctx, "update", "payment_settings", ctx.practiceId, { enabled: p.enabled, accountId: p.accountId });
    refresh();
    return { ok: true };
  } catch (e) {
    unstable_rethrow(e);
    return { ok: false, error: e instanceof z.ZodError ? e.issues[0].message : e instanceof Error ? e.message : String(e) };
  }
}
