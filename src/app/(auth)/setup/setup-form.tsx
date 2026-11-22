"use client";

import { useActionState } from "react";
import { setupOwner } from "@/app/auth-actions";
import { PASSWORD_MIN } from "@/lib/password-rules";

export function SetupForm() {
  const [state, action, pending] = useActionState(setupOwner, null);
  return (
    <form action={action} className="flex flex-col gap-3">
      <div>
        <label className="label" htmlFor="practiceName">Practice name</label>
        <input id="practiceName" name="practiceName" className="input" required />
      </div>
      <div>
        <label className="label" htmlFor="name">Your name</label>
        <input id="name" name="name" className="input" autoComplete="name" required />
      </div>
      <div>
        <label className="label" htmlFor="email">Email</label>
        <input id="email" name="email" type="email" className="input" autoComplete="username" required />
      </div>
      <div>
        <label className="label" htmlFor="password">Password</label>
        <input id="password" name="password" type="password" className="input" autoComplete="new-password" minLength={PASSWORD_MIN} required />
        <p className="mt-1 text-[11px] text-muted">At least {PASSWORD_MIN} characters. A short sentence works well.</p>
      </div>
      {state?.error && <p className="text-[13px] text-danger" role="alert">{state.error}</p>}
      <button className="btn btn-primary mt-1" disabled={pending}>{pending ? "Creating…" : "Create owner account"}</button>
    </form>
  );
}
