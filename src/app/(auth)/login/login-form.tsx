"use client";

import { useActionState } from "react";
import { login } from "@/app/auth-actions";

export function LoginForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState(login, null);
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="next" value={next} />
      <div>
        <label className="label" htmlFor="email">Email</label>
        <input id="email" name="email" type="email" autoComplete="username" className="input" required autoFocus />
      </div>
      <div>
        <label className="label" htmlFor="password">Password</label>
        <input id="password" name="password" type="password" autoComplete="current-password" className="input" required />
      </div>
      {state?.error && <p className="text-[13px] text-danger" role="alert">{state.error}</p>}
      <button className="btn btn-primary mt-1" disabled={pending}>{pending ? "Signing in…" : "Sign in"}</button>
      <p className="text-[11px] text-muted">Forgot your password? Ask the practice owner to reset it.</p>
    </form>
  );
}
