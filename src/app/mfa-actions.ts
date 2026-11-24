"use server";

import { and, eq, isNull, ne } from "drizzle-orm";
import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import QRCode from "qrcode";
import { z } from "zod";
import { schema as s } from "@/db";
import { beginEnroll, checkCode, confirmEnroll, disableMfa, MfaError, newRecovery } from "@/db/mfa";
import { verifyPassword } from "@/lib/password";
import { audit, getContext, requirePermission } from "@/lib/session";
import { otpauthUri } from "@/lib/totp";

/*
 * Two-step sign-in: setting it up on your own account, recovery codes,
 * turning it off, and (owner) requiring it for everyone or resetting it for
 * someone who lost their phone.
 */

export type MfaResult = { ok: true; secret?: string; qrSvg?: string; codes?: string[] } | { ok: false; error: string };

function fail(e: unknown): MfaResult {
  unstable_rethrow(e);
  if (e instanceof z.ZodError) return { ok: false, error: e.issues[0].message };
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

const own = () => getContext({ allowMustChange: true, allowMfaSetup: true });

/** Step 1: a new secret and the QR code for the authenticator app. */
export async function startMfaSetup(): Promise<MfaResult> {
  try {
    const ctx = await own();
    const secret = await beginEnroll(ctx.db, ctx.user.id);
    const qrSvg = await QRCode.toString(otpauthUri(secret, ctx.user.email, ctx.practice.name), { type: "svg", margin: 1, errorCorrectionLevel: "M" });
    return { ok: true, secret, qrSvg };
  } catch (e) {
    return fail(e);
  }
}

/** Step 2: the first code turns it on. Other devices are signed out. */
export async function confirmMfaSetup(code: string): Promise<MfaResult> {
  try {
    const ctx = await own();
    const codes = await confirmEnroll(ctx.db, ctx.user.id, z.string().max(20).parse(code));
    await ctx.db.update(s.sessions).set({ revokedAt: new Date() }).where(and(eq(s.sessions.userId, ctx.user.id), isNull(s.sessions.revokedAt), ne(s.sessions.id, ctx.sessionId)));
    await audit(ctx, "mfa_enable", "user", ctx.user.id);
    refresh();
    return { ok: true, codes };
  } catch (e) {
    return fail(e);
  }
}

/** New recovery codes (the old ones stop working). Needs a current code from the app. */
export async function renewRecoveryCodes(code: string): Promise<MfaResult> {
  try {
    const ctx = await own();
    const [u] = await ctx.db.select().from(s.users).where(eq(s.users.id, ctx.user.id));
    if ((await checkCode(ctx.db, u, z.string().max(20).parse(code))) !== "app") throw new MfaError("Enter the current code from your authenticator app");
    const codes = await newRecovery(ctx.db, ctx.user.id);
    await audit(ctx, "mfa_new_recovery_codes", "user", ctx.user.id);
    refresh();
    return { ok: true, codes };
  } catch (e) {
    return fail(e);
  }
}

/** Turn it off on your own account (not allowed while the practice requires it). Needs your password. */
export async function turnOffMfa(password: string): Promise<MfaResult> {
  try {
    const ctx = await own();
    if (ctx.practice.requireMfa) throw new MfaError("Your practice requires two-step sign-in, so it can't be turned off. To move it to a new phone, ask the owner to reset it.");
    const [u] = await ctx.db.select().from(s.users).where(eq(s.users.id, ctx.user.id));
    if (!(await verifyPassword(String(password ?? ""), u.passwordHash))) throw new MfaError("Password is incorrect");
    await disableMfa(ctx.db, u.id);
    await audit(ctx, "mfa_disable", "user", u.id);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Throw away a pending setup (they pressed Set up and then Cancel). */
export async function cancelMfaSetup(): Promise<MfaResult> {
  try {
    const ctx = await own();
    await ctx.db.update(s.users).set({ mfaPendingSecret: null }).where(eq(s.users.id, ctx.user.id));
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Owner: someone lost their phone and their recovery codes. They're signed out and set it up again at next sign-in. */
export async function resetStaffMfa(userId: number): Promise<MfaResult> {
  try {
    const ctx = await requirePermission("staff.manage");
    const id = z.number().int().positive().parse(userId);
    const [u] = await ctx.db.select().from(s.users).where(and(eq(s.users.practiceId, ctx.practiceId), eq(s.users.id, id)));
    if (!u) throw new MfaError("Staff member not found");
    if (u.id === ctx.user.id) throw new MfaError("Change your own two-step sign-in on My account");
    await disableMfa(ctx.db, u.id);
    await ctx.db.update(s.sessions).set({ revokedAt: new Date() }).where(and(eq(s.sessions.userId, u.id), isNull(s.sessions.revokedAt)));
    await audit(ctx, "mfa_reset", "user", u.id);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Owner: require two-step sign-in for everyone. The owner must have it on first, so nobody is locked out. */
export async function setRequireMfa(on: boolean): Promise<MfaResult> {
  try {
    const ctx = await requirePermission("practice.manage");
    if (on && !ctx.user.mfaEnabled) throw new MfaError("Turn on two-step sign-in for your own account first (My account)");
    await ctx.db.update(s.practices).set({ requireMfa: !!on }).where(eq(s.practices.id, ctx.practiceId));
    await audit(ctx, on ? "require_mfa" : "unrequire_mfa", "practice", ctx.practiceId);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
