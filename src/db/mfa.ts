import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import * as s from "./schema";
import type { AnyDb } from "./recall-setup";
import { open, seal } from "../lib/secret-box";
import { hashRecovery, looksLikeRecovery, newRecoveryCodes, newSecret, verifyTotp } from "../lib/totp";

/*
 * Two-step sign-in, in the database: setting up an authenticator app,
 * checking a code (or a one-time recovery code), and the short-lived
 * challenge between the password and the session.
 */

export class MfaError extends Error {}

export const CHALLENGE_MINUTES = 10;
export const MAX_CODE_TRIES = 5;
export const LOCK_MINUTES = 15;

const sha = (t: string) => createHash("sha256").update(t).digest("hex");
type User = typeof s.users.$inferSelect;

async function userRow(db: AnyDb, userId: number) {
  const [u] = await db.select().from(s.users).where(eq(s.users.id, userId));
  if (!u) throw new MfaError("User not found");
  return u;
}

/** Start setting up: a new secret, kept (encrypted) until the first code confirms it. */
export async function beginEnroll(db: AnyDb, userId: number) {
  const u = await userRow(db, userId);
  if (u.mfaEnabledAt) throw new MfaError("Two-step sign-in is already on");
  const secret = newSecret();
  await db.update(s.users).set({ mfaPendingSecret: seal(secret) }).where(eq(s.users.id, userId));
  return secret;
}

export async function pendingSecret(db: AnyDb, userId: number) {
  const u = await userRow(db, userId);
  return u.mfaPendingSecret ? open(u.mfaPendingSecret) : null;
}

/** The first code from the app turns it on; returns the recovery codes (shown once). */
export async function confirmEnroll(db: AnyDb, userId: number, code: string, now = Date.now()) {
  const u = await userRow(db, userId);
  if (u.mfaEnabledAt) throw new MfaError("Two-step sign-in is already on");
  if (!u.mfaPendingSecret) throw new MfaError("Start again: press Set up");
  const step = verifyTotp(open(u.mfaPendingSecret), code, now);
  if (step == null) throw new MfaError("That code didn't match. Use the newest code in the app, and check that your phone's clock is set automatically.");
  const codes = newRecoveryCodes();
  await db
    .update(s.users)
    .set({ mfaSecret: u.mfaPendingSecret, mfaPendingSecret: null, mfaEnabledAt: new Date(now), mfaLastStep: step, mfaRecoveryHashes: codes.map(hashRecovery) })
    .where(eq(s.users.id, userId));
  return codes;
}

/** Check a code from the app or a recovery code. Each works once. */
export async function checkCode(db: AnyDb, u: Pick<User, "id" | "mfaSecret" | "mfaLastStep" | "mfaRecoveryHashes">, code: string, now = Date.now()): Promise<"app" | "recovery" | null> {
  if (!u.mfaSecret) return null;
  const digits = code.replace(/\s/g, "");
  if (/^\d{6}$/.test(digits)) {
    const step = verifyTotp(open(u.mfaSecret), digits, now, u.mfaLastStep);
    if (step == null) return null;
    // only one request can move the step forward: a replayed code loses the race
    const moved = await db
      .update(s.users)
      .set({ mfaLastStep: step })
      .where(and(eq(s.users.id, u.id), or(isNull(s.users.mfaLastStep), lt(s.users.mfaLastStep, step))))
      .returning({ id: s.users.id });
    return moved.length ? "app" : null;
  }
  if (!looksLikeRecovery(code)) return null;
  const h = hashRecovery(code);
  if (!u.mfaRecoveryHashes.includes(h)) return null;
  const used = await db
    .update(s.users)
    .set({ mfaRecoveryHashes: sql`${s.users.mfaRecoveryHashes} - ${h}::text` })
    .where(and(eq(s.users.id, u.id), sql`${s.users.mfaRecoveryHashes} ? ${h}`))
    .returning({ id: s.users.id });
  return used.length ? "recovery" : null;
}

export async function disableMfa(db: AnyDb, userId: number) {
  await db.update(s.users).set({ mfaSecret: null, mfaPendingSecret: null, mfaEnabledAt: null, mfaLastStep: null, mfaRecoveryHashes: [] }).where(eq(s.users.id, userId));
}

export async function newRecovery(db: AnyDb, userId: number) {
  const u = await userRow(db, userId);
  if (!u.mfaEnabledAt) throw new MfaError("Turn on two-step sign-in first");
  const codes = newRecoveryCodes();
  await db.update(s.users).set({ mfaRecoveryHashes: codes.map(hashRecovery) }).where(eq(s.users.id, userId));
  return codes;
}

/** After a correct password: a challenge token for the code step (old ones for this user are dropped). */
export async function createChallenge(db: AnyDb, userId: number, next: string | null, now = Date.now()) {
  await db.delete(s.loginChallenges).where(or(eq(s.loginChallenges.userId, userId), lt(s.loginChallenges.expiresAt, new Date(now))));
  const token = randomBytes(32).toString("base64url");
  await db.insert(s.loginChallenges).values({ id: sha(token), userId, next, expiresAt: new Date(now + CHALLENGE_MINUTES * 60_000) });
  return token;
}

export async function challengeUser(db: AnyDb, token: string, now = Date.now()) {
  const [row] = await db.select({ c: s.loginChallenges, u: s.users }).from(s.loginChallenges).innerJoin(s.users, eq(s.users.id, s.loginChallenges.userId)).where(eq(s.loginChallenges.id, sha(token)));
  if (!row || row.c.expiresAt.getTime() <= now || !row.u.active) return null;
  return row;
}

export type ChallengeResult =
  | { ok: true; user: User; next: string | null; method: "app" | "recovery"; recoveryLeft: number }
  | { ok: false; error: string; user: User | null; locked: boolean };

/** The code step. Five wrong codes end the challenge and lock the account for a while, like wrong passwords. */
export async function answerChallenge(db: AnyDb, token: string, code: string, now = Date.now()): Promise<ChallengeResult> {
  const row = await challengeUser(db, token, now);
  if (!row) return { ok: false, error: "Your sign-in timed out. Enter your password again.", user: null, locked: false };
  const { c, u } = row;
  const method = await checkCode(db, u, code, now);
  if (!method) {
    const tries = c.attempts + 1;
    if (tries >= MAX_CODE_TRIES) {
      await db.delete(s.loginChallenges).where(eq(s.loginChallenges.id, c.id));
      await db.update(s.users).set({ lockedUntil: new Date(now + LOCK_MINUTES * 60_000) }).where(eq(s.users.id, u.id));
      return { ok: false, error: `Too many wrong codes. Try again in ${LOCK_MINUTES} minutes, or ask the owner to reset your two-step sign-in.`, user: u, locked: true };
    }
    await db.update(s.loginChallenges).set({ attempts: tries }).where(eq(s.loginChallenges.id, c.id));
    return { ok: false, error: `That code didn't work (${MAX_CODE_TRIES - tries} ${MAX_CODE_TRIES - tries === 1 ? "try" : "tries"} left).`, user: u, locked: false };
  }
  await db.delete(s.loginChallenges).where(eq(s.loginChallenges.id, c.id));
  const left = method === "recovery" ? u.mfaRecoveryHashes.length - 1 : u.mfaRecoveryHashes.length;
  return { ok: true, user: u, next: c.next, method, recoveryLeft: left };
}
