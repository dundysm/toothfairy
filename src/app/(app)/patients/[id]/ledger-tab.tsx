"use client";

import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import { postAdjustment, postPayment, reverseLedgerEntry, type ActionResult } from "@/app/actions";
import type { AgingBuckets } from "@/lib/aging";
import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";

type Entry = {
  id: number;
  kind: string;
  amountCents: number;
  postedOn: string;
  description: string;
  method: string | null;
  reference: string | null;
  reversesId: number | null;
  patientId: number;
  patientFirst: string;
  providerAbbr: string | null;
  balance: number;
  isReversed: boolean;
};

const KIND_LABEL: Record<string, string> = {
  charge: "Charge",
  payment: "Pt payment",
  insurance_payment: "Ins payment",
  adjustment: "Adjustment",
};

export function LedgerTab(props: {
  patientId: number;
  family: { id: number; name: string }[];
  entries: Entry[];
  aging: AgingBuckets;
  today: string;
  guarantorName: string;
  canPost: boolean;
  canReverse: boolean;
}) {
  const { patientId, family, entries, aging, today, guarantorName, canPost, canReverse } = props;
  const [mode, setMode] = useState<"payment" | "adjustment">("payment");
  const [onlyThis, setOnlyThis] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const shown = onlyThis ? entries.filter((e) => e.patientId === patientId) : entries;

  function reverse(e: Entry) {
    if (!confirm(`Reverse "${e.description}" (${money(e.amountCents)})? An offsetting entry will be posted today.`)) return;
    start(async () => {
      const r = await reverseLedgerEntry(e.id);
      setError(r.ok ? null : r.error);
    });
  }

  const buckets: [string, number][] = [
    ["0–30", aging.current],
    ["31–60", aging.d31_60],
    ["61–90", aging.d61_90],
    ["90+", aging.over90],
  ];

  return (
    <div className={`grid grid-cols-1 gap-4 ${canPost ? "xl:grid-cols-[1fr_300px]" : ""}`}>
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-5 gap-3">
          {buckets.map(([label, v]) => (
            <div key={label} className="card px-3 py-2.5">
              <div className="text-[11px] text-muted">{label} days</div>
              <div className={`text-[15px] font-semibold tabular-nums ${label === "90+" && v ? "text-danger" : ""}`}>{money(v)}</div>
            </div>
          ))}
          <div className="card border-accent/40 bg-accent-soft px-3 py-2.5">
            <div className="text-[11px] text-accent">Family balance</div>
            <div className="text-[15px] font-semibold tabular-nums">{money(aging.balance)}</div>
          </div>
        </div>

        <div className="card overflow-hidden">
          <div className="flex items-center border-b border-line px-4 py-2.5">
            <div className="text-[13px] font-medium">Account of {guarantorName}</div>
            <label className="ml-auto flex items-center gap-1.5 text-xs text-muted">
              <input type="checkbox" checked={onlyThis} onChange={(e) => setOnlyThis(e.target.checked)} />
              This patient only
            </label>
          </div>
          {error && <p className="px-4 pt-2 text-[13px] text-danger">{error}</p>}
          <table className="table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Patient</th>
                <th>Type</th>
                <th>Description</th>
                <th>Prov</th>
                <th className="text-right">Charges</th>
                <th className="text-right">Credits</th>
                <th className="text-right">Balance</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {shown.map((e) => (
                <tr key={e.id} className={e.isReversed || e.reversesId ? "text-muted" : ""}>
                  <td className="whitespace-nowrap">{formatDate(e.postedOn)}</td>
                  <td>{e.patientFirst}</td>
                  <td className="text-xs">{KIND_LABEL[e.kind]}</td>
                  <td className={e.isReversed ? "line-through" : ""}>
                    {e.description}
                    {e.method && <span className="ml-1 text-xs text-muted">({e.method}{e.reference ? ` ${e.reference}` : ""})</span>}
                  </td>
                  <td className="text-xs">{e.providerAbbr ?? ""}</td>
                  <td className="text-right tabular-nums">{e.amountCents > 0 ? money(e.amountCents) : ""}</td>
                  <td className="text-right tabular-nums">{e.amountCents < 0 ? money(-e.amountCents) : ""}</td>
                  <td className="text-right font-medium tabular-nums">{onlyThis ? "" : money(e.balance)}</td>
                  <td className="text-right">
                    {canReverse && !e.isReversed && !e.reversesId && (
                      <button className="text-xs text-muted hover:text-danger" disabled={pending} onClick={() => reverse(e)} title="Reverse">↺</button>
                    )}
                  </td>
                </tr>
              ))}
              {!shown.length && <tr><td colSpan={9} className="py-6 text-center text-muted">No transactions.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {canPost && (
      <div className="card h-fit p-4">
        <div className="mb-3 grid grid-cols-2 gap-1 rounded-md bg-bg p-1">
          {(["payment", "adjustment"] as const).map((m) => (
            <button key={m} onClick={() => setMode(m)} className={`rounded px-2 py-1 text-xs font-medium capitalize ${mode === m ? "bg-panel shadow-sm" : "text-muted"}`}>
              {m}
            </button>
          ))}
        </div>
        {mode === "payment" ? (
          <PaymentForm patientId={patientId} family={family} today={today} />
        ) : (
          <AdjustmentForm patientId={patientId} family={family} today={today} />
        )}
      </div>
      )}
    </div>
  );
}

function useResetOnSuccess(state: ActionResult | null) {
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok) ref.current?.reset();
  }, [state]);
  return ref;
}

function PatientSelect({ patientId, family }: { patientId: number; family: { id: number; name: string }[] }) {
  return (
    <div>
      <label className="label" htmlFor="patientId">Apply to</label>
      <select id="patientId" name="patientId" className="input" defaultValue={patientId}>
        {family.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
      </select>
    </div>
  );
}

function PaymentForm({ patientId, family, today }: { patientId: number; family: { id: number; name: string }[]; today: string }) {
  const [state, action, pending] = useActionState(postPayment, null);
  const ref = useResetOnSuccess(state);
  return (
    <form ref={ref} action={action} className="flex flex-col gap-3">
      <PatientSelect patientId={patientId} family={family} />
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="label" htmlFor="kind">From</label>
          <select id="kind" name="kind" className="input">
            <option value="payment">Patient</option>
            <option value="insurance_payment">Insurance</option>
          </select>
        </div>
        <div>
          <label className="label" htmlFor="method">Method</label>
          <select id="method" name="method" className="input">
            <option value="card">Card</option>
            <option value="cash">Cash</option>
            <option value="check">Check</option>
            <option value="eft">EFT</option>
            <option value="other">Other</option>
          </select>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="label" htmlFor="amount">Amount</label>
          <input id="amount" name="amount" className="input" inputMode="decimal" placeholder="0.00" required />
        </div>
        <div>
          <label className="label" htmlFor="postedOn">Date</label>
          <input id="postedOn" name="postedOn" type="date" className="input" defaultValue={today} required />
        </div>
      </div>
      <div>
        <label className="label" htmlFor="reference">Reference</label>
        <input id="reference" name="reference" className="input" placeholder="Check #, last 4, claim #" />
      </div>
      {state && !state.ok && <p className="text-[13px] text-danger">{state.error}</p>}
      {state?.ok && <p className="text-[13px] text-accent">Payment posted.</p>}
      <button className="btn btn-primary" disabled={pending}>{pending ? "Posting…" : "Post payment"}</button>
    </form>
  );
}

function AdjustmentForm({ patientId, family, today }: { patientId: number; family: { id: number; name: string }[]; today: string }) {
  const [state, action, pending] = useActionState(postAdjustment, null);
  const ref = useResetOnSuccess(state);
  return (
    <form ref={ref} action={action} className="flex flex-col gap-3">
      <PatientSelect patientId={patientId} family={family} />
      <div>
        <label className="label" htmlFor="direction">Type</label>
        <select id="direction" name="direction" className="input">
          <option value="credit">Credit (−) write-off, discount, courtesy</option>
          <option value="debit">Charge (+) refund, NSF fee, finance charge</option>
        </select>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="label" htmlFor="adj-amount">Amount</label>
          <input id="adj-amount" name="amount" className="input" inputMode="decimal" placeholder="0.00" required />
        </div>
        <div>
          <label className="label" htmlFor="adj-date">Date</label>
          <input id="adj-date" name="postedOn" type="date" className="input" defaultValue={today} required />
        </div>
      </div>
      <div>
        <label className="label" htmlFor="reason">Reason</label>
        <input id="reason" name="reason" className="input" placeholder="e.g. PPO write-off" required />
      </div>
      {state && !state.ok && <p className="text-[13px] text-danger">{state.error}</p>}
      {state?.ok && <p className="text-[13px] text-accent">Adjustment posted.</p>}
      <button className="btn btn-primary" disabled={pending}>{pending ? "Posting…" : "Post adjustment"}</button>
    </form>
  );
}
