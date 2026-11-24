import { Suspense } from "react";
import type { Metadata } from "next";
import { asc, eq, sql } from "drizzle-orm";
import { schema as s } from "@/db";
import { NoAccess } from "@/components/no-access";
import { getContext } from "@/lib/session";
import { listProviders } from "@/server/queries";
import { StaffManager } from "./staff-manager";

export const metadata: Metadata = { title: "Staff" };

export default function StaffPage() {
  return (
    <div className="p-6">
      <h1 className="mb-1 text-[17px] font-semibold tracking-tight">Staff</h1>
      <p className="mb-4 text-[13px] text-muted">Who can sign in, and what their role lets them do.</p>
      <Suspense fallback={<div className="text-muted">Loading…</div>}>
        <Staff />
      </Suspense>
    </div>
  );
}

async function Staff() {
  const ctx = await getContext();
  if (!ctx.can("staff.manage")) return <NoAccess role={ctx.user.role} what="staff management" />;
  const rows = await ctx.db
    .select({
      id: s.users.id,
      name: s.users.name,
      email: s.users.email,
      role: s.users.role,
      providerId: s.users.providerId,
      active: s.users.active,
      mustChangePassword: s.users.mustChangePassword,
      locked: sql<boolean>`coalesce(${s.users.lockedUntil} > now(), false)`,
      lastLoginAt: s.users.lastLoginAt,
      mfa: sql<boolean>`${s.users.mfaEnabledAt} is not null`,
      // fully qualified on purpose: drizzle drops table prefixes in single-table selects
      activeSessions: sql<number>`(select count(*)::int from sessions ss where ss.user_id = "users"."id" and ss.revoked_at is null and ss.expires_at > now())`,
    })
    .from(s.users)
    .where(eq(s.users.practiceId, ctx.practiceId))
    .orderBy(sql`${s.users.active} desc`, asc(s.users.name));
  const providers = await listProviders(ctx);
  return (
    <StaffManager
      me={ctx.user.id}
      requireMfa={ctx.practice.requireMfa}
      canRequire={ctx.can("practice.manage")}
      meMfa={ctx.user.mfaEnabled}
      staff={rows.map((r) => ({
        ...r,
        lastLoginAt: r.lastLoginAt?.toISOString() ?? null,
      }))}
      providers={providers.map((p) => ({ id: p.id, label: `${p.abbr} · ${p.firstName} ${p.lastName}` }))}
    />
  );
}
