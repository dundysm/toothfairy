import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { and, eq, isNull } from "drizzle-orm";
import { getDb, schema as s } from "@/db";
import { formatDate, todayISO } from "./dates";
import { roleCan, type Permission, type Role } from "./permissions";

/*
 * Request context = who is acting, for which practice.
 *
 * Sessions are server-side rows (revocable). The cookie carries a random
 * 32-byte token; the DB stores only sha256(token), so a DB leak doesn't leak
 * live sessions.
 *
 * Timeouts (HIPAA automatic logoff): idle IDLE_MINUTES, absolute ABSOLUTE_HOURS.
 */

export const SESSION_COOKIE = "tf_session";
const IDLE_MINUTES = 60;
const ABSOLUTE_HOURS = 12;

const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

export async function createSession(user: { id: number; practiceId: number }) {
  const db = await getDb();
  const token = randomBytes(32).toString("base64url");
  const h = await headers();
  const expiresAt = new Date(Date.now() + ABSOLUTE_HOURS * 3600_000);
  await db.insert(s.sessions).values({
    id: hashToken(token),
    userId: user.id,
    practiceId: user.practiceId,
    expiresAt,
    ip: h.get("x-forwarded-for")?.split(",")[0].trim() ?? null,
    userAgent: h.get("user-agent")?.slice(0, 300) ?? null,
  });
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });
}

/** Revoke the current session and clear the cookie. Server actions only. */
export async function destroySession() {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) {
    const db = await getDb();
    await db.update(s.sessions).set({ revokedAt: new Date() }).where(eq(s.sessions.id, hashToken(token)));
  }
  jar.delete(SESSION_COOKIE);
}

/** Look up the signed-in user, or null. Never redirects. */
export async function readSession() {
  await connection(); // session checks compare against the clock: always request-time
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const db = await getDb();
  const [row] = await db
    .select({ session: s.sessions, user: s.users, practice: s.practices })
    .from(s.sessions)
    .innerJoin(s.users, eq(s.users.id, s.sessions.userId))
    .innerJoin(s.practices, eq(s.practices.id, s.sessions.practiceId))
    .where(and(eq(s.sessions.id, hashToken(token)), isNull(s.sessions.revokedAt)));
  if (!row) return null;
  const now = Date.now();
  const idleMs = now - row.session.lastSeenAt.getTime();
  if (row.session.expiresAt.getTime() <= now || idleMs > IDLE_MINUTES * 60_000 || !row.user.active) {
    await db.update(s.sessions).set({ revokedAt: new Date() }).where(eq(s.sessions.id, row.session.id));
    return null;
  }
  // slide the idle window, at most once a minute
  if (idleMs > 60_000) {
    await db.update(s.sessions).set({ lastSeenAt: new Date() }).where(eq(s.sessions.id, row.session.id));
  }
  return { db, user: row.user, practice: row.practice, sessionId: row.session.id };
}

export async function getContext(opts: { allowMustChange?: boolean; allowMfaSetup?: boolean } = {}) {
  const sess = await readSession();
  if (!sess) redirect("/login");
  const { db, user, practice } = sess;
  if (user.mustChangePassword && !opts.allowMustChange) redirect("/account?required=1");
  // the practice requires two-step sign-in: nothing else until it's set up
  if (practice.requireMfa && !user.mfaEnabledAt && !opts.allowMfaSetup) redirect("/account?mfa=required");
  const role = user.role as Role;
  return {
    db,
    practice,
    practiceId: practice.id,
    user: { id: user.id, name: user.name, email: user.email, role, providerId: user.providerId, mfaEnabled: !!user.mfaEnabledAt },
    actor: user.name,
    sessionId: sess.sessionId,
    today: todayISO(practice.timezone),
    can: (p: Permission) => roleCan(role, p),
  };
}

export type Ctx = Awaited<ReturnType<typeof getContext>>;

/** End-of-day close: nothing may be posted on or before the closed date. */
export function assertOpen(ctx: Ctx, postedOn: string) {
  const closed = ctx.practice.closedThrough;
  if (closed && postedOn <= closed) {
    throw new Error(`The books are closed through ${formatDate(closed)}. Use a later date, or ask the owner to reopen the day.`);
  }
}

export class PermissionError extends Error {}

/** For server actions: resolve the user and require a permission. */
export async function requirePermission(p: Permission) {
  const ctx = await getContext();
  if (!ctx.can(p)) throw new PermissionError("Your role doesn't allow this. Ask the practice owner.");
  return ctx;
}

export async function audit(ctx: Ctx, action: string, entity: string, entityId: number | null, data?: unknown) {
  await ctx.db.insert(s.auditEvents).values({
    practiceId: ctx.practiceId,
    userId: ctx.user.id,
    actor: ctx.actor,
    action,
    entity,
    entityId,
    data: data ?? null,
  });
}
