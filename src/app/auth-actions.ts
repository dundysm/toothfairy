"use server";

import { asc, count, eq, sql } from "drizzle-orm";
import { cookies } from "next/headers";
import { redirect, unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { getDb, schema as s } from "@/db";
import { dummyHash, hashPassword, passwordProblem, verifyPassword } from "@/lib/password";
import { audit, createSession, destroySession, getContext } from "@/lib/session";
import { answerChallenge, createChallenge } from "@/db/mfa";

export type FormState = { ok: boolean; error?: string; message?: string } | null;

const MAX_ATTEMPTS = 5;
/** Between the password and the code: a short-lived challenge token, only sent to /login pages. */
const MFA_COOKIE = "tf_mfa";
const LOCK_MINUTES = 15;

function safeNext(v: unknown): string {
  return typeof v === "string" && v.startsWith("/") && !v.startsWith("//") && !v.startsWith("/login") ? v : "/schedule";
}

async function auditRaw(practiceId: number, userId: number | null, actor: string, action: string, data?: unknown) {
  const db = await getDb();
  await db.insert(s.auditEvents).values({ practiceId, userId, actor, action, entity: "user", entityId: userId, data: data ?? null });
}

export async function login(_prev: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");
  const next = safeNext(form.get("next"));
  const generic = { ok: false, error: "Email or password is incorrect." };
  if (!email || !password) return generic;

  const db = await getDb();
  const [user] = await db.select().from(s.users).where(eq(s.users.email, email));
  if (!user) {
    await verifyPassword(password, await dummyHash()); // equalize timing
    return generic;
  }
  if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
    const mins = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60_000);
    return { ok: false, error: `Too many failed attempts. Try again in ${mins} minute${mins === 1 ? "" : "s"}, or ask the owner to reset your password.` };
  }
  const good = user.active && (await verifyPassword(password, user.passwordHash));
  if (!good) {
    const attempts = user.failedAttempts + 1;
    const lock = attempts >= MAX_ATTEMPTS;
    await db
      .update(s.users)
      .set({ failedAttempts: lock ? 0 : attempts, lockedUntil: lock ? new Date(Date.now() + LOCK_MINUTES * 60_000) : user.lockedUntil })
      .where(eq(s.users.id, user.id));
    await auditRaw(user.practiceId, user.id, user.name, lock ? "login_locked" : "login_failed", { attempts });
    return generic;
  }

  if (user.mfaEnabledAt) {
    // right password; now the code from their authenticator app
    await db.update(s.users).set({ failedAttempts: 0 }).where(eq(s.users.id, user.id));
    const token = await createChallenge(db, user.id, next);
    (await cookies()).set(MFA_COOKIE, token, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/login", maxAge: 600 });
    await auditRaw(user.practiceId, user.id, user.name, "login_password_ok", { mfa: true });
    redirect("/login/verify");
  }
  await db.update(s.users).set({ failedAttempts: 0, lockedUntil: null, lastLoginAt: new Date() }).where(eq(s.users.id, user.id));
  await createSession(user);
  await auditRaw(user.practiceId, user.id, user.name, "login");
  redirect(user.mustChangePassword ? "/account?required=1" : next);
}

/** The second step: a code from the authenticator app, or a recovery code. */
export async function verifyLoginCode(_prev: FormState, form: FormData): Promise<FormState> {
  const jar = await cookies();
  const token = jar.get(MFA_COOKIE)?.value;
  if (!token) return { ok: false, error: "Your sign-in timed out. Enter your password again." };
  const db = await getDb();
  const r = await answerChallenge(db, token, String(form.get("code") ?? ""));
  if (!r.ok) {
    if (r.user) await auditRaw(r.user.practiceId, r.user.id, r.user.name, r.locked ? "login_locked" : "mfa_failed");
    if (r.locked || !r.user) jar.delete({ name: MFA_COOKIE, path: "/login" });
    return { ok: false, error: r.error };
  }
  jar.delete({ name: MFA_COOKIE, path: "/login" });
  const u = r.user;
  await db.update(s.users).set({ failedAttempts: 0, lockedUntil: null, lastLoginAt: new Date() }).where(eq(s.users.id, u.id));
  await createSession(u);
  await auditRaw(u.practiceId, u.id, u.name, "login", { mfa: r.method, ...(r.method === "recovery" ? { recoveryLeft: r.recoveryLeft } : {}) });
  if (u.mustChangePassword) redirect("/account?required=1");
  if (r.method === "recovery" && r.recoveryLeft <= 3) redirect("/account?recovery=low");
  redirect(safeNext(r.next));
}

export async function logout() {
  try {
    const ctx = await getContext({ allowMustChange: true, allowMfaSetup: true });
    await audit(ctx, "logout", "user", ctx.user.id);
  } catch (e) {
    unstable_rethrow(e);
  }
  await destroySession();
  redirect("/login");
}

// ---------------------------------------------------------------- first run

const setupInput = z.object({
  practiceName: z.string().trim().min(2, "Practice name is required"),
  name: z.string().trim().min(2, "Your name is required"),
  email: z.string().trim().toLowerCase().email("Enter a valid email"),
  password: z.string(),
});

/** Only works while the system has no users at all: creates the practice (if needed) and its owner. */
export async function setupOwner(_prev: FormState, form: FormData): Promise<FormState> {
  const db = await getDb();
  const [{ n }] = await db.select({ n: count() }).from(s.users);
  if (n > 0) return { ok: false, error: "Setup is already complete. Sign in instead." };
  const parsed = setupInput.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };
  const { practiceName, name, email, password } = parsed.data;
  const problem = passwordProblem(password, { email, name });
  if (problem) return { ok: false, error: problem };

  const passwordHash = await hashPassword(password);
  const user = await db.transaction(async (tx) => {
    let [practice] = await tx.select().from(s.practices).orderBy(asc(s.practices.id)).limit(1);
    if (!practice) [practice] = await tx.insert(s.practices).values({ name: practiceName }).returning();
    else await tx.update(s.practices).set({ name: practiceName }).where(eq(s.practices.id, practice.id));
    const [u] = await tx.insert(s.users).values({ practiceId: practice.id, email, name, role: "owner", passwordHash }).returning();
    return u;
  });
  await createSession(user);
  await auditRaw(user.practiceId, user.id, user.name, "setup_owner");
  redirect("/schedule");
}

export async function needsSetup() {
  const db = await getDb();
  const [{ n }] = await db.select({ n: count() }).from(s.users);
  return n === 0;
}

// ---------------------------------------------------------------- own account

export async function changePassword(_prev: FormState, form: FormData): Promise<FormState> {
  try {
    const ctx = await getContext({ allowMustChange: true, allowMfaSetup: true });
    const current = String(form.get("current") ?? "");
    const next = String(form.get("next") ?? "");
    const confirm = String(form.get("confirm") ?? "");
    const [u] = await ctx.db.select().from(s.users).where(eq(s.users.id, ctx.user.id));
    if (!(await verifyPassword(current, u.passwordHash))) return { ok: false, error: "Current password is incorrect." };
    if (next !== confirm) return { ok: false, error: "New passwords don't match." };
    if (next === current) return { ok: false, error: "Choose a password you haven't been using." };
    const problem = passwordProblem(next, { email: u.email, name: u.name });
    if (problem) return { ok: false, error: problem };
    await ctx.db.update(s.users).set({ passwordHash: await hashPassword(next), mustChangePassword: false }).where(eq(s.users.id, u.id));
    // sign out every other session for this user
    await ctx.db
      .update(s.sessions)
      .set({ revokedAt: new Date() })
      .where(sql`${s.sessions.userId} = ${u.id} and ${s.sessions.id} <> ${ctx.sessionId} and ${s.sessions.revokedAt} is null`);
    await audit(ctx, "change_password", "user", u.id);
    return { ok: true, message: "Password changed. Other devices were signed out." };
  } catch (e) {
    unstable_rethrow(e);
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
