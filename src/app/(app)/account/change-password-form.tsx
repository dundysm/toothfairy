"use client";

import { useActionState, useEffect, useRef } from "react";
import Link from "next/link";
import { changePassword } from "@/app/auth-actions";
import { PASSWORD_MIN } from "@/lib/password-rules";

export function ChangePasswordForm() {
  const [state, action, pending] = useActionState(changePassword, null);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok) ref.current?.reset();
  }, [state]);
  return (
    <form ref={ref} action={action} className="card flex flex-col gap-3 p-4">
      <h2 className="text-[13px] font-semibold">Change password</h2>
      <div>
        <label className="label" htmlFor="current">Current password</label>
        <input id="current" name="current" type="password" autoComplete="current-password" className="input" required />
      </div>
      <div>
        <label className="label" htmlFor="next">New password</label>
        <input id="next" name="next" type="password" autoComplete="new-password" minLength={PASSWORD_MIN} className="input" required />
        <p className="mt-1 text-[11px] text-muted">At least {PASSWORD_MIN} characters.</p>
      </div>
      <div>
        <label className="label" htmlFor="confirm">Confirm new password</label>
        <input id="confirm" name="confirm" type="password" autoComplete="new-password" className="input" required />
      </div>
      {state?.error && <p className="text-[13px] text-danger" role="alert">{state.error}</p>}
      {state?.ok && (
        <p className="text-[13px] text-accent">
          {state.message} <Link href="/schedule" className="underline">Continue</Link>
        </p>
      )}
      <button className="btn btn-primary" disabled={pending}>{pending ? "Saving…" : "Change password"}</button>
    </form>
  );
}
