"use client";

import { useState, useTransition } from "react";
import { cancelMfaSetup, confirmMfaSetup, renewRecoveryCodes, startMfaSetup, turnOffMfa, type MfaResult } from "@/app/mfa-actions";

type Props = { enabledOn: string | null; recoveryLeft: number; required: boolean; practiceName: string };

/** Two-step sign-in on My account: set up (QR + first code), recovery codes once, renew, turn off. */
export function MfaPanel({ enabledOn, recoveryLeft, required, practiceName }: Props) {
  const [setup, setSetup] = useState<{ secret: string; qrSvg: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function run(fn: () => Promise<MfaResult>, then: (r: Extract<MfaResult, { ok: true }>) => void) {
    start(async () => {
      const r = await fn();
      if (!r.ok) return setError(r.error);
      setError(null);
      then(r);
    });
  }

  if (codes) return <RecoveryCodes codes={codes} practiceName={practiceName} onDone={() => setCodes(null)} />;

  return (
    <section className="card flex flex-col gap-3 p-4 text-[13px]">
      <div className="flex items-center gap-2">
        <h2 className="text-[14px] font-semibold">Two-step sign-in</h2>
        <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${enabledOn ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}`}>{enabledOn ? "On" : "Off"}</span>
      </div>

      {enabledOn ? (
        <>
          <p className="text-muted">On since {new Date(enabledOn).toLocaleDateString()}. After your password, Toothfairy asks for the code from your authenticator app. {recoveryLeft} recovery code{recoveryLeft === 1 ? "" : "s"} left.</p>
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <label className="label" htmlFor="renew-code">Current code</label>
              <input id="renew-code" className="input w-28 font-mono" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} placeholder="000000" />
            </div>
            <button className="btn btn-sm" disabled={pending || code.length !== 6} onClick={() => run(() => renewRecoveryCodes(code), (r) => { setCode(""); setCodes(r.codes ?? []); })}>New recovery codes</button>
            {!required && (
              <button
                className="btn btn-sm btn-danger ml-auto"
                disabled={pending}
                onClick={() => {
                  const pw = prompt("Turn off two-step sign-in? Enter your password:");
                  if (pw) run(() => turnOffMfa(pw), () => undefined);
                }}
              >
                Turn off
              </button>
            )}
          </div>
          {required && <p className="text-[12px] text-muted">Your practice requires two-step sign-in. New phone? Ask the owner to reset it, then set it up again.</p>}
        </>
      ) : setup ? (
        <>
          <ol className="list-decimal space-y-1 pl-5">
            <li>Open an authenticator app on your phone (Google Authenticator, Microsoft Authenticator, 1Password, Authy…) and add an account.</li>
            <li>Scan this code, or type the key by hand.</li>
            <li>Enter the 6-digit code the app shows.</li>
          </ol>
          <div className="flex flex-wrap items-center gap-4">
            <div className="h-44 w-44 rounded-md border border-line bg-white p-1 [&>svg]:h-full [&>svg]:w-full" aria-label="QR code for your authenticator app" role="img" dangerouslySetInnerHTML={{ __html: setup.qrSvg }} />
            <div className="min-w-0 flex-1">
              <div className="text-[11px] text-muted">Key (if you can&apos;t scan)</div>
              <code className="block rounded bg-bg px-2 py-1 font-mono text-[12px] break-all select-all">{setup.secret.replace(/(.{4})/g, "$1 ").trim()}</code>
            </div>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <label className="label" htmlFor="first-code">Code from the app</label>
              <input id="first-code" className="input w-32 text-center font-mono tracking-widest" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} placeholder="000000" autoFocus />
            </div>
            <button className="btn btn-primary btn-sm" disabled={pending || code.length !== 6} onClick={() => run(() => confirmMfaSetup(code), (r) => { setSetup(null); setCode(""); setCodes(r.codes ?? []); })}>Turn on</button>
            <button className="btn btn-sm" disabled={pending} onClick={() => run(cancelMfaSetup, () => { setSetup(null); setCode(""); })}>Cancel</button>
          </div>
        </>
      ) : (
        <>
          <p className="text-muted">Protect your account with a code from your phone as well as your password, so a stolen or guessed password isn&apos;t enough to see patient records.</p>
          <div><button className="btn btn-primary btn-sm" disabled={pending} onClick={() => run(startMfaSetup, (r) => setSetup({ secret: r.secret!, qrSvg: r.qrSvg! }))}>Set up</button></div>
        </>
      )}
      {error && <p className="text-danger">{error}</p>}
    </section>
  );
}

function RecoveryCodes({ codes, practiceName, onDone }: { codes: string[]; practiceName: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  const text = `Toothfairy recovery codes (${practiceName})\nEach code works once.\n\n${codes.join("\n")}\n`;
  return (
    <section className="card flex flex-col gap-3 p-4 text-[13px]">
      <h2 className="text-[14px] font-semibold">Save your recovery codes</h2>
      <p className="text-muted">If you lose your phone, sign in with one of these instead of a code. Each works once. This is the only time they&apos;re shown — print them or keep them somewhere safe (not on the same phone).</p>
      <ul className="grid grid-cols-2 gap-x-6 gap-y-1 rounded-md bg-bg px-4 py-3 font-mono text-[14px]">
        {codes.map((c) => <li key={c}>{c}</li>)}
      </ul>
      <div className="flex flex-wrap gap-2">
        <button className="btn btn-sm" onClick={() => navigator.clipboard.writeText(text).then(() => setCopied(true))}>{copied ? "Copied" : "Copy"}</button>
        <button
          className="btn btn-sm"
          onClick={() => {
            const w = window.open("", "_blank", "width=420,height=520");
            if (!w) return;
            w.document.title = "Recovery codes";
            const pre = w.document.createElement("pre");
            pre.style.font = "16px ui-monospace, monospace";
            pre.textContent = text;
            w.document.body.appendChild(pre);
            w.print();
          }}
        >
          Print
        </button>
      </div>
      <label className="flex items-center gap-2"><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> I&apos;ve saved these codes</label>
      <div><button className="btn btn-primary btn-sm" disabled={!saved} onClick={onDone}>Done</button></div>
    </section>
  );
}
