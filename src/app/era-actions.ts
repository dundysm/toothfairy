"use server";

import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { closeRemittance, EraError, makeTestEra, postEra } from "@/db/era";
import { audit, requirePermission } from "@/lib/session";

/* ERA (835) posting: post the ready claims, mark a remittance done, and (development only) make a test ERA. */

export type EraResult = { ok: true; id?: number; posted?: number; paidCents?: number; failed?: string[] } | { ok: false; error: string };

const id = z.coerce.number().int().positive();

function fail(e: unknown): EraResult {
  unstable_rethrow(e);
  if (e instanceof z.ZodError) return { ok: false, error: e.issues[0].message };
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

export async function postRemittance(remittanceId: number, indexes: number[]): Promise<EraResult> {
  try {
    const ctx = await requirePermission("claims.manage");
    if (!ctx.can("ledger.post")) throw new EraError("Your role can't post payments");
    const picks = z.array(z.number().int().min(0)).min(1, "Pick at least one claim").max(5000).parse(indexes);
    const r = await postEra(ctx.db, ctx.practice, id.parse(remittanceId), picks, ctx.user.id, ctx.today);
    await audit(ctx, "post", "remittance", remittanceId, { claims: r.posted.map((p) => p.claimId), failed: r.failed.length, paidOn: r.paidOn });
    refresh();
    return { ok: true, posted: r.posted.length, paidCents: r.posted.reduce((a, p) => a + p.paidCents, 0), failed: r.failed };
  } catch (e) {
    return fail(e);
  }
}

export async function setRemittanceDone(remittanceId: number, done: boolean): Promise<EraResult> {
  try {
    const ctx = await requirePermission("claims.manage");
    await closeRemittance(ctx.db, ctx.practiceId, id.parse(remittanceId), done);
    await audit(ctx, done ? "close" : "reopen", "remittance", remittanceId);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function makeTestRemittance(): Promise<EraResult> {
  try {
    if (process.env.NODE_ENV === "production") throw new EraError("Test ERAs are for development only");
    const ctx = await requirePermission("claims.manage");
    const newId = await makeTestEra(ctx.db, ctx.practice, ctx.today, ctx.user.id);
    await audit(ctx, "import", "remittance", newId, { test: true });
    refresh();
    return { ok: true, id: newId };
  } catch (e) {
    return fail(e);
  }
}
