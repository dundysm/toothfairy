"use client";

import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import { createStaff, resetStaffPassword, setStaffActive, signOutStaff, updateStaff, type StaffState } from "@/app/staff-actions";
import { resetStaffMfa, setRequireMfa } from "@/app/mfa-actions";
import { ROLE_LABEL, ROLE_PERMISSIONS, type Role } from "@/lib/permissions";

type Staff = {
  id: number;
  name: string;
  email: string;
  role: Role;
  providerId: number | null;
  active: boolean;
  mustChangePassword: boolean;
  locked: boolean;
  lastLoginAt: string | null;
  activeSessions: number;
  mfa: boolean;
};

const ROLES = Object.keys(ROLE_LABEL) as Role[];

export function StaffManager({ me, staff, providers, requireMfa, canRequire, meMfa }: { me: number; staff: Staff[]; providers: { id: number; label: string }[]; requireMfa: boolean; canRequire: boolean; meMfa: boolean }) {
  const [reveal, setReveal] = useState<{ name: string; password: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function run(fn: () => Promise<StaffState>, confirmText?: string) {
    if (confirmText && !confirm(confirmText)) return;
    start(async () => {
      const r = await fn();
      if (!r?.ok) return setError(r?.error ?? "Something went wrong");
      setError(null);
      if (r.tempPassword) setReveal({ name: r.forName ?? "", password: r.tempPassword });
    });
  }

  return (
    <div className="flex flex-col gap-4">
      {reveal && <TempPassword name={reveal.name} password={reveal.password} onDone={() => setReveal(null)} />}
      {error && (
        <div className="rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-[13px] text-danger">
          {error} <button className="ml-2 underline" onClick={() => setError(null)}>dismiss</button>
        </div>
      )}

      <div className="card flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-[13px]">
        <div className="flex-1">
          <div className="font-medium">Two-step sign-in {requireMfa ? "required for everyone" : "optional"}</div>
          <div className="text-muted">
            {staff.filter((u) => u.active && u.mfa).length} of {staff.filter((u) => u.active).length} active staff use an authenticator app.
            {requireMfa ? " Anyone without it sets it up the next time they sign in." : " Requiring it means a stolen password alone can't open patient records."}
          </div>
        </div>
        {canRequire && (
          <button
            className={`btn btn-sm ${requireMfa ? "" : "btn-primary"}`}
            disabled={pending || (!requireMfa && !meMfa)}
            title={!requireMfa && !meMfa ? "Turn it on for your own account first (My account)" : undefined}
            onClick={() => run(async () => { const r = await setRequireMfa(!requireMfa); return r.ok ? { ok: true } : { ok: false, error: r.error }; }, requireMfa ? "Stop requiring two-step sign-in? People who set it up keep using it." : "Require two-step sign-in for everyone? Staff without it must set it up at their next sign-in.")}
          >
            {requireMfa ? "Stop requiring" : "Require for everyone"}
          </button>
        )}
        {canRequire && !requireMfa && !meMfa && <span className="w-full text-[12px] text-muted">Turn it on for your own account first, on My account.</span>}
      </div>

      <div className="card overflow-hidden">
        <table className="table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Role</th>
              <th>Provider record</th>
              <th>Status</th>
              <th>Last sign-in</th>
              <th className="text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {staff.map((u) => (
              <tr key={u.id} className={u.active ? "" : "text-muted"}>
                <td>
                  <div className="font-medium">{u.name}{u.id === me && <span className="ml-1 text-xs text-muted">(you)</span>}</div>
                  <div className="text-xs text-muted">{u.email}</div>
                </td>
                <td colSpan={2}>
                  <RoleForm user={u} providers={providers} disabled={!u.active} onError={setError} />
                </td>
                <td>
                  {!u.active ? (
                    <span className="chip bg-slate-100 text-slate-500">Deactivated</span>
                  ) : u.locked ? (
                    <span className="chip bg-red-50 text-red-700">Locked</span>
                  ) : u.mustChangePassword ? (
                    <span className="chip bg-amber-50 text-amber-800">Temp password</span>
                  ) : (
                    <span className="chip bg-emerald-50 text-emerald-700">Active</span>
                  )}
                  {u.activeSessions > 0 && <div className="mt-0.5 text-[11px] text-muted">{u.activeSessions} signed-in session{u.activeSessions === 1 ? "" : "s"}</div>}
                  <div className={`mt-0.5 text-[11px] ${u.mfa ? "text-emerald-700" : requireMfa && u.active ? "text-warn" : "text-muted"}`}>{u.mfa ? "Two-step on" : requireMfa ? "Two-step: sets up at next sign-in" : "Two-step off"}</div>
                </td>
                <td className="text-xs">{u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString() : "Never"}</td>
                <td className="text-right whitespace-nowrap">
                  {u.active ? (
                    <div className="flex justify-end gap-1">
                      <button className="btn btn-sm" disabled={pending} onClick={() => run(() => resetStaffPassword(u.id), `Reset ${u.name}'s password? They'll be signed out and get a one-time password.`)}>Reset password</button>
                      {u.activeSessions > 0 && (
                        <button className="btn btn-sm" disabled={pending} onClick={() => run(() => signOutStaff(u.id))}>Sign out</button>
                      )}
                      {u.mfa && u.id !== me && (
                        <button className="btn btn-sm" disabled={pending} onClick={() => run(async () => { const r = await resetStaffMfa(u.id); return r.ok ? { ok: true } : { ok: false, error: r.error }; }, `Reset ${u.name}'s two-step sign-in? Use this when they've lost their phone and recovery codes. They'll be signed out and set it up again.`)}>Reset two-step</button>
                      )}
                      {u.id !== me && (
                        <button className="btn btn-sm btn-danger" disabled={pending} onClick={() => run(() => setStaffActive(u.id, false), `Deactivate ${u.name}? They won't be able to sign in. Their history stays.`)}>Deactivate</button>
                      )}
                    </div>
                  ) : (
                    <button className="btn btn-sm" disabled={pending} onClick={() => run(() => setStaffActive(u.id, true))}>Reactivate</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <AddStaff providers={providers} onCreated={(name, password) => setReveal({ name, password })} />
        <RoleMatrix />
      </div>
    </div>
  );
}

function RoleForm({ user, providers, disabled, onError }: { user: Staff; providers: { id: number; label: string }[]; disabled: boolean; onError: (e: string) => void }) {
  const [state, action, pending] = useActionState(updateStaff, null);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state && !state.ok && state.error) {
      onError(state.error);
      ref.current?.reset();
    }
  }, [state, onError]);
  return (
    <form ref={ref} action={action} className="flex gap-2">
      <input type="hidden" name="id" value={user.id} />
      <select name="role" defaultValue={user.role} disabled={disabled || pending} className="input w-36 py-1" onChange={(e) => e.currentTarget.form?.requestSubmit()} aria-label={`Role for ${user.name}`}>
        {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
      </select>
      <select name="providerId" defaultValue={user.providerId ?? ""} disabled={disabled || pending} className="input w-44 py-1" onChange={(e) => e.currentTarget.form?.requestSubmit()} aria-label={`Provider record for ${user.name}`}>
        <option value="">— none —</option>
        {providers.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
      </select>
    </form>
  );
}

function AddStaff({ providers, onCreated }: { providers: { id: number; label: string }[]; onCreated: (name: string, password: string) => void }) {
  const [state, action, pending] = useActionState(createStaff, null);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok && state.tempPassword) {
      onCreated(state.forName ?? "", state.tempPassword);
      ref.current?.reset();
    }
  }, [state, onCreated]);
  return (
    <form ref={ref} action={action} className="card flex flex-col gap-3 p-4">
      <h2 className="text-[13px] font-semibold">Add staff member</h2>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="label" htmlFor="s-name">Name</label>
          <input id="s-name" name="name" className="input" required />
        </div>
        <div>
          <label className="label" htmlFor="s-email">Email (their sign-in)</label>
          <input id="s-email" name="email" type="email" className="input" required />
        </div>
        <div>
          <label className="label" htmlFor="s-role">Role</label>
          <select id="s-role" name="role" className="input" defaultValue="front_desk">
            {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="s-prov">Provider record (clinicians)</label>
          <select id="s-prov" name="providerId" className="input" defaultValue="">
            <option value="">— none —</option>
            {providers.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </div>
      </div>
      {state && !state.ok && <p className="text-[13px] text-danger">{state.error}</p>}
      <button className="btn btn-primary" disabled={pending}>{pending ? "Adding…" : "Add and create one-time password"}</button>
      <p className="text-[11px] text-muted">They sign in with the one-time password and must choose their own.</p>
    </form>
  );
}

function TempPassword({ name, password, onDone }: { name: string; password: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="card border-accent/40 bg-accent-soft p-4">
      <div className="text-[13px] font-semibold">One-time password for {name}</div>
      <p className="text-[12px] text-muted">Give it to them in person. It won&apos;t be shown again; they&apos;ll set their own at first sign-in.</p>
      <div className="mt-2 flex items-center gap-2">
        <code className="rounded-md border border-line bg-panel px-3 py-1.5 font-mono text-[15px] tracking-wider">{password}</code>
        <button
          className="btn btn-sm"
          onClick={async () => {
            await navigator.clipboard.writeText(password);
            setCopied(true);
          }}
        >
          {copied ? "Copied" : "Copy"}
        </button>
        <button className="btn btn-sm ml-auto" onClick={onDone}>Done</button>
      </div>
    </div>
  );
}

function RoleMatrix() {
  const perms = ROLE_PERMISSIONS.owner;
  return (
    <div className="card overflow-auto">
      <h2 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">What each role can do</h2>
      <table className="table text-[12px]">
        <thead>
          <tr>
            <th />
            {ROLES.map((r) => <th key={r} className="text-center normal-case">{ROLE_LABEL[r].split(" ")[0]}</th>)}
          </tr>
        </thead>
        <tbody>
          {perms.map((p) => (
            <tr key={p}>
              <td className="font-mono text-[11px]">{p}</td>
              {ROLES.map((r) => (
                <td key={r} className="text-center">{ROLE_PERMISSIONS[r].includes(p) ? <span className="text-accent">●</span> : <span className="text-line">○</span>}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
