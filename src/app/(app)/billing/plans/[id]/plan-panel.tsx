"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { cancelPaymentPlan, markPlanSignedOnPaper, signPaymentPlan } from "@/app/payment-plan-actions";
import { SignaturePad, type SignaturePadHandle } from "@/components/signature-pad";
import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";
import type { PlanState } from "@/lib/payment-plan";

type PlanInfo = { id: number; status: "active" | "completed" | "cancelled"; signedName: string | null; signedAt: string | null; hasSignature: boolean };

export function PlanPanel(props: { plan: PlanInfo; state: PlanState; interestCents: number; feesCents: number; principalCents: number; signerName: string; canPost: boolean; timezone: string }) {
  const { plan, state, interestCents, feesCents, principalCents, signerName, canPost, timezone } = props;
  const [signing, setSigning] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function cancel() {
    const reason = prompt("Cancel this payment plan? What's left on it stays on the account as an ordinary balance.\n\nReason:");
    if (reason == null) return;
    start(async () => {
      const r = await cancelPaymentPlan(plan.id, reason);
      setError(r.ok ? null : r.error);
    });
  }

  function onPaper() {
    const name = prompt("Who signed the printed agreement?", signerName);
    if (name == null) return;
    start(async () => {
      const r = await markPlanSignedOnPaper({ planId: plan.id, signedName: name });
      setError(r.ok ? null : r.error);
    });
  }

  const rows: [string, number, string?][] = [
    ["Amount financed", principalCents],
    ...(interestCents ? ([["Interest so far", interestCents]] as [string, number][]) : []),
    ...(feesCents ? ([["Late fees", feesCents]] as [string, number][]) : []),
    ["Paid toward plan", -state.paidCents],
  ];

  return (
    <aside className="flex h-fit flex-col gap-4">
      <div className="card p-4">
        <h2 className="text-[13px] font-semibold">Where it stands</h2>
        <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-[13px]">
          {rows.map(([label, v]) => (
            <div key={label} className="contents">
              <dt className="text-muted">{label}</dt>
              <dd className="text-right tabular-nums">{v < 0 ? `−${money(-v)}` : money(v)}</dd>
            </div>
          ))}
          <dt className="border-t border-line pt-1 font-semibold">Left on plan</dt>
          <dd className="border-t border-line pt-1 text-right font-semibold tabular-nums">{money(Math.max(0, state.balanceCents))}</dd>
        </dl>
        {plan.status === "active" && (
          <div className="mt-3 flex flex-col gap-1 text-[13px]">
            {state.pastDueCents > 0 && <p className={`font-medium ${state.late ? "text-danger" : "text-warn"}`}>{money(state.pastDueCents)} behind{state.late ? " — past the grace period" : ""}</p>}
            {state.nextDue ? <p>Next: {money(state.nextDue.cents)} due {formatDate(state.nextDue.dueOn)}</p> : state.balanceCents > 0 && <p>The schedule has ended; everything left is due now.</p>}
            <p className="text-muted">{state.covered} payment{state.covered === 1 ? "" : "s"} made in full · last due {formatDate(state.finalDueOn)}</p>
          </div>
        )}
      </div>

      <div className="card flex flex-col gap-2 p-4">
        <h2 className="text-[13px] font-semibold">Agreement</h2>
        {plan.signedAt ? (
          <p className="text-[13px]">
            Signed by {plan.signedName} on {new Date(plan.signedAt).toLocaleDateString("en-US", { timeZone: timezone, month: "short", day: "numeric", year: "numeric" })}
            {!plan.hasSignature && " (on paper)"}
          </p>
        ) : (
          <p className={`text-[13px] ${plan.status === "active" ? "text-warn" : "text-muted"}`}>{plan.status === "active" ? "Not signed yet." : "Never signed."}</p>
        )}
        <Link className="btn btn-sm" href={`/billing/plans/${plan.id}/print`} target="_blank">Print agreement</Link>
        {canPost && plan.status === "active" && !plan.signedAt && (
          <>
            <button className="btn btn-sm btn-primary" disabled={pending} onClick={() => setSigning(true)}>Sign on screen</button>
            <button className="btn btn-sm" disabled={pending} onClick={onPaper}>Signed on paper</button>
          </>
        )}
        {canPost && plan.status === "active" && (
          <button className="mt-2 text-left text-xs text-muted hover:text-danger" disabled={pending} onClick={cancel}>Cancel plan…</button>
        )}
        {error && <p className="text-[13px] text-danger">{error}</p>}
      </div>
      {signing && <SignDialog planId={plan.id} signerName={signerName} onClose={() => setSigning(false)} />}
    </aside>
  );
}

function SignDialog({ planId, signerName, onClose }: { planId: number; signerName: string; onClose: () => void }) {
  const pad = useRef<SignaturePadHandle>(null);
  const [name, setName] = useState(signerName);
  const [agree, setAgree] = useState(false);
  const [hasInk, setHasInk] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function submit() {
    const signature = pad.current?.toDataURL();
    if (!signature) return setError("Please sign in the box.");
    start(async () => {
      const r = await signPaymentPlan({ planId, signedName: name, signature });
      if (!r.ok) return setError(r.error);
      onClose();
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" role="dialog" aria-modal="true" aria-label="Sign payment plan">
      <div className="card w-full max-w-lg p-5">
        <h2 className="text-[15px] font-semibold">Sign the payment plan</h2>
        <p className="mt-1 text-[13px] text-muted">Hand the screen to the patient. They should read the agreement (Print agreement shows it in full) before signing.</p>
        <label className="mt-3 flex items-start gap-2 text-[13px]">
          <input type="checkbox" className="mt-0.5" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
          I have read the payment plan agreement, including the Truth in Lending disclosure, and I agree to make the payments as scheduled.
        </label>
        <div className="mt-3">
          <SignaturePad ref={pad} onChange={setHasInk} />
          <div className="mt-1 flex justify-end">
            <button className="text-xs text-muted underline" onClick={() => pad.current?.clear()}>Clear</button>
          </div>
        </div>
        <div className="mt-1">
          <label className="label" htmlFor="plan-signer">Signer&apos;s name</label>
          <input id="plan-signer" className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        {error && <p className="mt-3 text-[13px] text-danger">{error}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button className="btn" onClick={onClose} disabled={pending}>Cancel</button>
          <button className="btn btn-primary" onClick={submit} disabled={pending || !agree || !hasInk || name.trim().length < 2}>{pending ? "Saving…" : "Sign"}</button>
        </div>
      </div>
    </div>
  );
}
