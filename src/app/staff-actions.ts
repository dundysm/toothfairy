"use server";

import { randomBytes } from "node:crypto";
import { and, count, eq, isNull, ne } from "drizzle-orm";
import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { schema as s } from "@/db";
import { hashPassword } from "@/lib/password";
import { audit, requirePermission, type Ctx } from "@/lib/session";

export type StaffState = { ok: boolean; error?: string; tempPassword?: string; forName?: string } | null;

const roleEnum = z.enum(s.userRole.enumValues);

/** Readable one-time password: 4 groups of 4 from an unambiguous alphabet (~80 bits). */
function tempPassword() {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = randomBytes(16);
  const chars = [...bytes].map((b) => alphabet[b % alphabet.length]);
  return [0, 4, 8, 12].map((i) => chars.slice(i, i + 4).join("")).join("-");
}

async function ownUser(ctx: Ctx, id: number) {
  const [u] = await ctx.db.select().from(s.users).where(and(eq(s.users.practiceId, ctx.practiceId), eq(s.users.id, id)));
  if (!u) throw new Error("Staff member not found");
  return u;
}

async function assertNotLastOwner(ctx: Ctx, userId: number) {
  const [{ n }] = await ctx.db
    .select({ n: count() })
    .from(s.users)
    .where(and(eq(s.users.practiceId, ctx.practiceId), eq(s.users.role, "owner"), eq(s.users.active, true), ne(s.users.id, userId)));
  if (n === 0) throw new Error("The practice needs at least one active owner.");
}

async function ownProvider(ctx: Ctx, providerId: number | null) {
  if (!providerId) return;
  const [p] = await ctx.db.select({ id: s.providers.id }).from(s.providers).where(and(eq(s.providers.practiceId, ctx.practiceId), eq(s.providers.id, providerId)));
  if (!p) throw new Error("Provider not found");
}

function fail(e: unknown): StaffState {
  unstable_rethrow(e);
  if (e instanceof z.ZodError) return { ok: false, error: e.issues[0].message };
  const msg = e instanceof Error ? e.message : String(e);
  if (/users_email/.test(msg)) return { ok: false, error: "Someone already uses that email." };
  return { ok: false, error: msg };
}

const createInput = z.object({
  name: z.string().trim().min(2, "Name is required"),
  email: z.string().trim().toLowerCase().email("Enter a valid email"),
  role: roleEnum,
  providerId: z.union([z.coerce.number().int().positive(), z.literal("")]).transform((v) => (v === "" ? null : v)),
});

export async function createStaff(_prev: StaffState, form: FormData): Promise<StaffState> {
  try {
    const ctx = await requirePermission("staff.manage");
    const input = createInput.parse(Object.fromEntries(form));
    await ownProvider(ctx, input.providerId);
    const temp = tempPassword();
    const [u] = await ctx.db
      .insert(s.users)
      .values({ ...input, practiceId: ctx.practiceId, passwordHash: await hashPassword(temp), mustChangePassword: true })
      .returning();
    await audit(ctx, "create", "user", u.id, { role: u.role });
    refresh();
    return { ok: true, tempPassword: temp, forName: u.name };
  } catch (e) {
    return fail(e);
  }
}

const updateInput = z.object({
  id: z.coerce.number().int().positive(),
  role: roleEnum,
  providerId: z.union([z.coerce.number().int().positive(), z.literal("")]).transform((v) => (v === "" ? null : v)),
});

export async function updateStaff(_prev: StaffState, form: FormData): Promise<StaffState> {
  try {
    const ctx = await requirePermission("staff.manage");
    const input = updateInput.parse(Object.fromEntries(form));
    const u = await ownUser(ctx, input.id);
    if (u.role === "owner" && input.role !== "owner") await assertNotLastOwner(ctx, u.id);
    await ownProvider(ctx, input.providerId);
    await ctx.db.update(s.users).set({ role: input.role, providerId: input.providerId }).where(eq(s.users.id, u.id));
    await audit(ctx, "update", "user", u.id, { role: { from: u.role, to: input.role } });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function setStaffActive(id: number, active: boolean): Promise<StaffState> {
  try {
    const ctx = await requirePermission("staff.manage");
    const u = await ownUser(ctx, id);
    if (u.id === ctx.user.id && !active) throw new Error("You can't deactivate yourself.");
    if (u.role === "owner" && !active) await assertNotLastOwner(ctx, u.id);
    await ctx.db.update(s.users).set({ active }).where(eq(s.users.id, u.id));
    if (!active) await ctx.db.update(s.sessions).set({ revokedAt: new Date() }).where(and(eq(s.sessions.userId, u.id), isNull(s.sessions.revokedAt)));
    await audit(ctx, active ? "activate" : "deactivate", "user", u.id);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** New one-time password; the person must change it at next sign-in. Signs them out everywhere. */
export async function resetStaffPassword(id: number): Promise<StaffState> {
  try {
    const ctx = await requirePermission("staff.manage");
    const u = await ownUser(ctx, id);
    const temp = tempPassword();
    await ctx.db
      .update(s.users)
      .set({ passwordHash: await hashPassword(temp), mustChangePassword: true, failedAttempts: 0, lockedUntil: null })
      .where(eq(s.users.id, u.id));
    await ctx.db.update(s.sessions).set({ revokedAt: new Date() }).where(and(eq(s.sessions.userId, u.id), isNull(s.sessions.revokedAt)));
    await audit(ctx, "reset_password", "user", u.id);
    refresh();
    return { ok: true, tempPassword: temp, forName: u.name };
  } catch (e) {
    return fail(e);
  }
}

export async function signOutStaff(id: number): Promise<StaffState> {
  try {
    const ctx = await requirePermission("staff.manage");
    const u = await ownUser(ctx, id);
    await ctx.db
      .update(s.sessions)
      .set({ revokedAt: new Date() })
      .where(and(eq(s.sessions.userId, u.id), isNull(s.sessions.revokedAt), u.id === ctx.user.id ? ne(s.sessions.id, ctx.sessionId) : undefined));
    await audit(ctx, "sign_out_everywhere", "user", u.id);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
