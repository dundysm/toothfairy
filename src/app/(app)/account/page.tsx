import { Suspense } from "react";
import type { Metadata } from "next";
import { getContext } from "@/lib/session";
import { ROLE_LABEL } from "@/lib/permissions";
import { ChangePasswordForm } from "./change-password-form";
import { MfaPanel } from "./mfa-panel";
import { eq } from "drizzle-orm";
import { schema as s } from "@/db";

export const metadata: Metadata = { title: "My account" };

export default function AccountPage({ searchParams }: PageProps<"/account">) {
  return (
    <div className="p-6">
      <h1 className="mb-4 text-[17px] font-semibold tracking-tight">My account</h1>
      <Suspense fallback={<div className="text-muted">Loading…</div>}>
        <Account searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Account({ searchParams }: { searchParams: PageProps<"/account">["searchParams"] }) {
  const sp = await searchParams;
  const ctx = await getContext({ allowMustChange: true, allowMfaSetup: true });
  const required = sp.required === "1";
  const [me] = await ctx.db.select({ enabledAt: s.users.mfaEnabledAt, recovery: s.users.mfaRecoveryHashes }).from(s.users).where(eq(s.users.id, ctx.user.id));
  return (
    <div className="flex max-w-md flex-col gap-4">
      {required && (
        <div className="rounded-md border border-warn/30 bg-warn-soft px-3 py-2 text-[13px] text-warn">
          You signed in with a temporary password. Choose your own before continuing.
        </div>
      )}
      <div className="card p-4 text-[13px]">
        <div className="font-medium">{ctx.user.name}</div>
        <div className="text-muted">{ctx.user.email}</div>
        <div className="mt-1 text-muted">{ROLE_LABEL[ctx.user.role]} at {ctx.practice.name}</div>
      </div>
      {sp.mfa === "required" && !me.enabledAt && (
        <div className="rounded-md border border-warn/30 bg-warn-soft px-3 py-2 text-[13px] text-warn">
          {ctx.practice.name} requires two-step sign-in. Set it up below to continue.
        </div>
      )}
      {sp.recovery === "low" && me.enabledAt && (
        <div className="rounded-md border border-warn/30 bg-warn-soft px-3 py-2 text-[13px] text-warn">
          You signed in with a recovery code and have {me.recovery.length} left. Make new ones below (you&apos;ll need your authenticator app), or ask the owner to reset two-step sign-in if your phone is gone.
        </div>
      )}
      <ChangePasswordForm />
      <MfaPanel enabledOn={me.enabledAt?.toISOString() ?? null} recoveryLeft={me.recovery.length} required={ctx.practice.requireMfa} practiceName={ctx.practice.name} />
    </div>
  );
}
