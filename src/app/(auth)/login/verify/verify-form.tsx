"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { verifyLoginCode } from "@/app/auth-actions";

export function VerifyForm({ name }: { name: string }) {
  const [state, action, pending] = useActionState(verifyLoginCode, null);
  const [recovery, setRecovery] = useState(false);
  return (
    <form action={action} className="mt-1 flex flex-col gap-3">
      <p className="text-[13px] text-muted">
        {recovery ? `${name}, enter one of the recovery codes you saved when you set this up. Each works once.` : `${name}, open your authenticator app and enter the 6-digit code for Toothfairy.`}
      </p>
      <div>
        <label className="label" htmlFor="code">{recovery ? "Recovery code" : "Code"}</label>
        {recovery ? (
          <input key="r" id="code" name="code" className="input font-mono tracking-wider" autoComplete="off" placeholder="xxxx-xxxx" required autoFocus />
        ) : (
          <input key="c" id="code" name="code" className="input text-center font-mono text-[18px] tracking-[0.4em]" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} placeholder="000000" required autoFocus />
        )}
      </div>
      {state?.error && <p className="text-[13px] text-danger" role="alert">{state.error}</p>}
      <button className="btn btn-primary" disabled={pending}>{pending ? "Checking…" : "Sign in"}</button>
      <div className="flex justify-between text-[12px]">
        <button type="button" className="text-muted underline" onClick={() => setRecovery(!recovery)}>{recovery ? "Use the app instead" : "Lost your phone? Use a recovery code"}</button>
        <Link className="text-muted underline" href="/login">Start over</Link>
      </div>
      <p className="text-[11px] text-muted">No phone and no recovery codes? Ask the practice owner to reset your two-step sign-in.</p>
    </form>
  );
}
