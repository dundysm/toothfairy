"use client";

import Link from "next/link";
import { useActionState, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { reverseLedgerEntry } from "@/app/actions";
import { generateStatement, sendStatementNow, postAdjustment, receivePayment, refundCredit, voidPayment, type BillingResult } from "@/app/billing-actions";
import type { AgingBuckets } from "@/lib/aging";
import { allocatePayment, type MemberDebt } from "@/lib/allocate";
import { statementMethodLabel } from "@/lib/email";
import { formatDate } from "@/lib/dates";
import { money, parseMoney } from "@/lib/money";
import { splitTowardPlan, type Frequency, type PlanState } from "@/lib/payment-plan";
import { STAGE_LABEL, type Stage } from "@/lib/collections";
import { PlanDialog } from "./plan-dialog";

type PlanInfo = { id: number; installmentCents: number; frequency: Frequency; signed: boolean; state: PlanState };
const PER: Record<Frequency, string> = { monthly: "a month", biweekly: "every 2 weeks", weekly: "a week" };

type Entry = {
  id: number;
  kind: string;
  amountCents: number;
  postedOn: string;
  description: string;
  method: string | null;
  reference: string | null;
  reversesId: number | null;
  paymentId: number | null;
  claimId: number | null;
  patientId: number;
  patientFirst: string;
  providerAbbr: string | null;
  balance: number;
  isReversed: boolean;
};

type Member = { id: number; name: string; balanceCents: number };

const KIND_LABEL: Record<string, string> = {
  charge: "Charge",
  payment: "Pt payment",
  insurance_payment: "Ins payment",
  adjustment: "Adjustment",
  refund: "Refund",
};

export function LedgerTab(props: {
  patientId: number;
  guarantorId: number;
  family: Member[];
  members: MemberDebt[];
  entries: Entry[];
  aging: AgingBuckets;
  pendingInsuranceCents: number;
  statements: { id: number; statementDate: string; amountDueCents: number; method: string; emailedTo: string | null; viewedAt: string | null; paidOnlineCents: number }[];
  /** why statements can't be emailed / texted to the guarantor (null = they can) */
  emailBlock: string | null;
  textBlock: string | null;
  closedThrough: string | null;
  today: string;
  guarantorName: string;
  canPost: boolean;
  canReverse: boolean;
  /** the account's active payment plan */
  plan: PlanInfo | null;
  collection: { stage: Stage; agencyName: string | null; nextActionOn: string | null } | null;
}) {
  const { patientId, guarantorId, family, members, entries, aging, pendingInsuranceCents, statements, emailBlock, textBlock, closedThrough, today, guarantorName, canPost, canReverse, plan, collection } = props;
  const [planOpen, setPlanOpen] = useState(false);
  const credit = aging.balance < 0 ? -aging.balance : 0;
  const [mode, setMode] = useState<"payment" | "adjustment" | "refund">("payment");
  const [onlyThis, setOnlyThis] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const shown = onlyThis ? entries.filter((e) => e.patientId === patientId) : entries;
  const modes: ("payment" | "adjustment" | "refund")[] = canReverse && credit > 0 ? ["payment", "adjustment", "refund"] : ["payment", "adjustment"];
  // the refund tab disappears once the credit is used up
  const active = modes.includes(mode) ? mode : "payment";

  function reverse(e: Entry) {
    if (!confirm(`Reverse "${e.description}" (${money(e.amountCents)})? An offsetting entry will be posted today.`)) return;
    start(async () => {
      const r = await reverseLedgerEntry(e.id);
      setError(r.ok ? null : r.error);
    });
  }

  function voidPay(e: Entry) {
    const reason = prompt(`Void payment #${e.paymentId}? Every part of it is reversed today.\n\nReason (e.g. "bounced check", "keyed wrong amount"):`);
    if (reason == null) return;
    start(async () => {
      const r = await voidPayment(e.paymentId!, reason);
      setError(r.ok ? null : r.error);
    });
  }

  function statement() {
    start(async () => {
      const r = await generateStatement(guarantorId);
      if (!r.ok) return setError(r.error);
      setError(null);
      window.open(`/billing/statements/print?id=${r.id}`, "_blank");
    });
  }

  const [notice, setNotice] = useState<string | null>(null);
  function sendIt(channel: "email" | "text") {
    start(async () => {
      const r = await sendStatementNow({ guarantorId, channel });
      setError(r.ok ? null : r.error);
      setNotice(r.ok ? (channel === "email" ? "Statement emailed" : "Statement texted") : null);
    });
  }

  const buckets: [string, number][] = [
    ["0–30", aging.current],
    ["31–60", aging.d31_60],
    ["61–90", aging.d61_90],
    ["90+", aging.over90],
  ];
  const lastStatement = statements[0];

  return (
    <div className={`grid grid-cols-1 gap-4 ${canPost ? "xl:grid-cols-[1fr_320px]" : ""}`}>
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-3 gap-3 lg:grid-cols-6">
          {buckets.map(([label, v]) => (
            <div key={label} className="card px-3 py-2.5">
              <div className="text-[11px] text-muted">{label} days</div>
              <div className={`text-[15px] font-semibold tabular-nums ${label === "90+" && v ? "text-danger" : ""}`}>{money(v)}</div>
            </div>
          ))}
          <div className="card px-3 py-2.5">
            <div className="text-[11px] text-muted">Est. insurance</div>
            <div className="text-[15px] font-semibold tabular-nums">{money(pendingInsuranceCents)}</div>
          </div>
          <div className="card border-accent/40 bg-accent-soft px-3 py-2.5">
            <div className="text-[11px] text-accent">{credit ? "Credit balance" : "Family balance"}</div>
            <div className="text-[15px] font-semibold tabular-nums">{money(credit || aging.balance)}</div>
            {!credit && pendingInsuranceCents > 0 && (
              <div className="text-[11px] text-muted">Pt portion {money(Math.max(0, aging.balance - pendingInsuranceCents))}</div>
            )}
          </div>
        </div>

        {plan && (
          <div className={`card flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-[13px] ${plan.state.late ? "border-danger/40" : ""}`}>
            <span className="font-medium">Payment plan</span>
            <span>{money(plan.installmentCents)} {PER[plan.frequency]}</span>
            {plan.state.nextDue && <span className="text-muted">next {money(plan.state.nextDue.cents)} on {formatDate(plan.state.nextDue.dueOn)}</span>}
            {plan.state.pastDueCents > 0 && <span className={`font-medium ${plan.state.late ? "text-danger" : "text-warn"}`}>{money(plan.state.pastDueCents)} behind</span>}
            <span className="text-muted">{money(Math.max(0, plan.state.balanceCents))} left on plan</span>
            {!plan.signed && <span className="rounded bg-warn-soft px-1.5 py-0.5 text-[11px] font-medium text-warn">Not signed</span>}
            <Link className="ml-auto text-xs underline" href={`/billing/plans/${plan.id}`}>Open plan</Link>
          </div>
        )}
        {collection && (
          <div className="card flex flex-wrap items-center gap-x-4 gap-y-1 border-danger/40 px-4 py-2.5 text-[13px]">
            <span className="font-medium text-danger">{collection.stage === "agency" ? `At collection agency: ${collection.agencyName}` : `In collections — ${STAGE_LABEL[collection.stage]}`}</span>
            {collection.stage === "agency" && <span className="text-muted">Statements are on hold; the agency is collecting.</span>}
            {collection.nextActionOn && <span className="text-muted">Follow up {formatDate(collection.nextActionOn)}</span>}
            <Link className="ml-auto text-xs underline" href={`/billing/collections/${guarantorId}`}>Collection log</Link>
          </div>
        )}

        <div className="card overflow-hidden">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-2.5">
            <div className="text-[13px] font-medium">Account of {guarantorName}</div>
            <span className="text-xs text-muted">
              {lastStatement ? (
                <>Last statement <Link className="underline" href={`/billing/statements/print?id=${lastStatement.id}`} target="_blank">{formatDate(lastStatement.statementDate)}</Link> ({money(lastStatement.amountDueCents)} due){lastStatement.method !== "print" && <> · {statementMethodLabel(lastStatement.method)}{lastStatement.viewedAt ? `, opened ${formatDate(lastStatement.viewedAt.slice(0, 10))}` : ", not opened yet"}</>}{lastStatement.paidOnlineCents > 0 && <> · {money(lastStatement.paidOnlineCents)} paid online</>}</>
              ) : (
                "No statements yet"
              )}
            </span>
            {canPost && aging.balance > 0 && (
              <button className="btn btn-sm" disabled={pending} onClick={statement}>Print statement</button>
            )}
            {canPost && aging.balance > 0 && (
              <>
                <button className="btn btn-sm" disabled={pending || !!emailBlock} title={emailBlock ? `Can't email: ${emailBlock}` : "Email a link to the statement (opened with the account holder's date of birth)"} onClick={() => sendIt("email")}>
                  Email statement
                </button>
                <button className="btn btn-sm" disabled={pending || !!textBlock} title={textBlock ? `Can't text: ${textBlock}` : "Text a link to the statement (opened with the account holder's date of birth)"} onClick={() => sendIt("text")}>
                  Text statement
                </button>
              </>
            )}
            {canPost && !plan && aging.balance > 0 && collection?.stage !== "agency" && (
              <button className="btn btn-sm" disabled={pending} onClick={() => setPlanOpen(true)}>Payment plan…</button>
            )}
            {notice && <span className="text-xs text-accent">{notice}</span>}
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
              {shown.map((e) => {
                const dead = e.isReversed || !!e.reversesId;
                const isPayment = e.paymentId != null && !e.claimId;
                return (
                  <tr key={e.id} className={dead ? "text-muted" : ""}>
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
                    <td className="whitespace-nowrap text-right">
                      {isPayment && !e.reversesId && (
                        <Link className="mr-2 text-xs text-muted hover:underline" href={`/billing/payments/${e.paymentId}`} title="Receipt">Receipt</Link>
                      )}
                      {canReverse && !dead && isPayment && (
                        <button className="text-xs text-muted hover:text-danger" disabled={pending} onClick={() => voidPay(e)} title="Void payment">Void</button>
                      )}
                      {canReverse && !dead && e.paymentId == null && !e.claimId && (
                        <button className="text-xs text-muted hover:text-danger" disabled={pending} onClick={() => reverse(e)} title="Reverse">↺</button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {!shown.length && <tr><td colSpan={9} className="py-6 text-center text-muted">No transactions.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {canPost && (
        <div className="card h-fit p-4">
          <div className={`mb-3 grid gap-1 rounded-md bg-bg p-1 ${modes.length === 3 ? "grid-cols-3" : "grid-cols-2"}`}>
            {modes.map((m) => (
              <button key={m} onClick={() => setMode(m)} className={`rounded px-2 py-1 text-xs font-medium capitalize ${active === m ? "bg-panel shadow-sm" : "text-muted"}`}>
                {m}
              </button>
            ))}
          </div>
          {closedThrough && <p className="mb-2 text-[11px] text-muted">Books closed through {formatDate(closedThrough)}.</p>}
          {active === "payment" && (
            <PaymentForm
              patientId={patientId}
              family={family}
              members={members}
              today={today}
              plan={plan ? { dueNowCents: plan.state.pastDueCents + (plan.state.nextDue?.cents ?? 0), balanceCents: Math.max(0, plan.state.balanceCents), otherBalanceCents: aging.balance - Math.max(0, plan.state.balanceCents) } : null}
            />
          )}
          {active === "adjustment" && <AdjustmentForm patientId={patientId} family={family} today={today} />}
          {active === "refund" && <RefundForm patientId={patientId} family={family} today={today} credit={credit} />}
        </div>
      )}
      {planOpen && (
        <PlanDialog
          guarantorId={guarantorId}
          guarantorName={guarantorName}
          balanceCents={aging.balance}
          pendingInsuranceCents={pendingInsuranceCents}
          today={today}
          onClose={() => setPlanOpen(false)}
        />
      )}
    </div>
  );
}

function useResetOnSuccess(state: BillingResult | null) {
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok) ref.current?.reset();
  }, [state]);
  return ref;
}

function PatientSelect({ patientId, family }: { patientId: number; family: Member[] }) {
  return (
    <div>
      <label className="label" htmlFor="patientId">Apply to</label>
      <select id="patientId" name="patientId" className="input" defaultValue={patientId}>
        {family.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
      </select>
    </div>
  );
}

function PaymentForm({ patientId, family, members, today, plan }: { patientId: number; family: Member[]; members: MemberDebt[]; today: string; plan: { dueNowCents: number; balanceCents: number; otherBalanceCents: number } | null }) {
  const [towardPlan, setTowardPlan] = useState<string | null>(null); // null = worked out from the amount
  const [source, setSource] = useState<"patient" | "insurance">("patient");
  const [method, setMethod] = useState("card");
  const [amount, setAmount] = useState("");
  const [receivedOn, setReceivedOn] = useState(today);
  const [reference, setReference] = useState("");
  const [split, setSplit] = useState<"auto" | "one" | "custom">(family.length > 1 ? "auto" : "one");
  const [custom, setCustom] = useState<Record<number, string>>({});
  const [result, setResult] = useState<BillingResult | null>(null);
  const [pending, start] = useTransition();

  const cents = parseMoney(amount) ?? 0;
  const nameOf = (id: number) => family.find((f) => f.id === id)?.name ?? "?";
  const preview = useMemo(() => {
    if (!cents || split !== "auto") return null;
    try {
      return allocatePayment(cents, members, { mode: "auto", fallbackPatientId: patientId });
    } catch {
      return null;
    }
  }, [cents, split, members, patientId]);
  const customSum = Object.values(custom).reduce((a, v) => a + (parseMoney(v) ?? 0), 0);
  const planDefault = plan && source === "patient" && cents ? splitTowardPlan(cents, { planDueNowCents: plan.dueNowCents, planBalanceCents: plan.balanceCents, otherBalanceCents: plan.otherBalanceCents }) : 0;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    start(async () => {
      const r = await receivePayment({
        patientId,
        source,
        method: method as "card",
        reference,
        amount,
        receivedOn,
        split,
        custom: split === "custom" ? Object.entries(custom).map(([pid, a]) => ({ patientId: Number(pid), amount: a })) : undefined,
        towardPlan: plan && source === "patient" ? (towardPlan ?? (planDefault / 100).toFixed(2)) : undefined,
      });
      setResult(r);
      if (r.ok) {
        setAmount("");
        setReference("");
        setCustom({});
        setTowardPlan(null);
      }
    });
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="label" htmlFor="source">From</label>
          <select id="source" className="input" value={source} onChange={(e) => setSource(e.target.value as "patient")}>
            <option value="patient">Patient</option>
            <option value="insurance">Insurance (no claim)</option>
          </select>
        </div>
        <div>
          <label className="label" htmlFor="method">Method</label>
          <select id="method" className="input" value={method} onChange={(e) => setMethod(e.target.value)}>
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
          <input id="amount" className="input" inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} required />
        </div>
        <div>
          <label className="label" htmlFor="receivedOn">Date</label>
          <input id="receivedOn" type="date" className="input" value={receivedOn} max={today} onChange={(e) => setReceivedOn(e.target.value)} required />
        </div>
      </div>
      <div>
        <label className="label" htmlFor="reference">{method === "check" ? "Check #" : method === "card" ? "Card last 4 / auth" : "Reference"}</label>
        <input id="reference" className="input" value={reference} onChange={(e) => setReference(e.target.value)} required={method === "check"} />
      </div>

      {family.length > 1 && (
        <fieldset className="flex flex-col gap-1.5">
          <legend className="label">Split</legend>
          {([
            ["auto", "Oldest balance first (family)"],
            ["one", `All to ${nameOf(patientId)}`],
            ["custom", "Custom split"],
          ] as const).map(([v, label]) => (
            <label key={v} className="flex items-center gap-2 text-[13px]">
              <input type="radio" name="split" value={v} checked={split === v} onChange={() => setSplit(v)} />
              {label}
            </label>
          ))}
        </fieldset>
      )}

      {split === "auto" && preview && (
        <ul className="rounded-md bg-bg px-3 py-2 text-[12px]">
          {preview.map((a) => (
            <li key={a.patientId} className="flex justify-between">
              <span>{nameOf(a.patientId)}</span>
              <span className="tabular-nums">{money(a.cents)}</span>
            </li>
          ))}
        </ul>
      )}

      {split === "custom" && (
        <div className="flex flex-col gap-1.5 rounded-md bg-bg px-3 py-2">
          {family.map((f) => (
            <div key={f.id} className="flex items-center gap-2 text-[12px]">
              <span className="flex-1">
                {f.name}
                <span className="ml-1 text-muted">owes {money(Math.max(0, f.balanceCents))}</span>
              </span>
              <input
                aria-label={`Amount for ${f.name}`}
                className="input w-24 py-1 text-right"
                inputMode="decimal"
                placeholder="0.00"
                value={custom[f.id] ?? ""}
                onChange={(e) => setCustom({ ...custom, [f.id]: e.target.value })}
              />
            </div>
          ))}
          <div className={`text-right text-[12px] tabular-nums ${customSum === cents ? "text-accent" : "text-warn"}`}>
            {money(customSum)} of {money(cents)}
          </div>
        </div>
      )}

      {plan && source === "patient" && (
        <div className="rounded-md bg-accent-soft px-3 py-2 text-[12px]">
          <label className="flex items-center gap-2" htmlFor="toward-plan">
            <span className="flex-1">Toward payment plan <span className="text-muted">({money(plan.dueNowCents)} due, {money(plan.balanceCents)} left)</span></span>
            <input id="toward-plan" className="input w-24 py-1 text-right" inputMode="decimal" value={towardPlan ?? (planDefault / 100).toFixed(2)} onChange={(e) => setTowardPlan(e.target.value)} />
          </label>
          {towardPlan == null && cents > 0 && <p className="mt-1 text-muted">The plan&apos;s installment first, then other charges, then paying the plan ahead.</p>}
        </div>
      )}

      {result && !result.ok && <p className="text-[13px] text-danger">{result.error}</p>}
      {result?.ok && (
        <p className="text-[13px] text-accent">
          Payment #{result.id} posted. <Link className="underline" href={`/billing/payments/${result.id}`}>Receipt</Link>
        </p>
      )}
      <button className="btn btn-primary" disabled={pending || !cents}>{pending ? "Posting…" : cents ? `Post ${money(cents)}` : "Post payment"}</button>
    </form>
  );
}

const ADJUSTMENT_REASONS = ["Courtesy discount", "Senior discount", "Small balance write-off", "Bad debt write-off", "Finance charge", "Returned check (NSF) fee", "Billing correction"];

function AdjustmentForm({ patientId, family, today }: { patientId: number; family: Member[]; today: string }) {
  const [state, action, pending] = useActionState(postAdjustment, null);
  const ref = useResetOnSuccess(state);
  return (
    <form ref={ref} action={action} className="flex flex-col gap-3">
      <PatientSelect patientId={patientId} family={family} />
      <div>
        <label className="label" htmlFor="direction">Type</label>
        <select id="direction" name="direction" className="input">
          <option value="credit">Credit (−) write-off, discount, courtesy</option>
          <option value="debit">Charge (+) NSF fee, finance charge, correction</option>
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
        <input id="reason" name="reason" className="input" list="adj-reasons" placeholder="Pick or type a reason" required />
        <datalist id="adj-reasons">
          {ADJUSTMENT_REASONS.map((r) => <option key={r} value={r} />)}
        </datalist>
      </div>
      {state && !state.ok && <p className="text-[13px] text-danger">{state.error}</p>}
      {state?.ok && <p className="text-[13px] text-accent">Adjustment posted.</p>}
      <button className="btn btn-primary" disabled={pending}>{pending ? "Posting…" : "Post adjustment"}</button>
    </form>
  );
}

function RefundForm({ patientId, family, today, credit }: { patientId: number; family: Member[]; today: string; credit: number }) {
  const [state, action, pending] = useActionState(refundCredit, null);
  const ref = useResetOnSuccess(state);
  return (
    <form ref={ref} action={action} className="flex flex-col gap-3">
      <p className="text-[12px] text-muted">The account has a {money(credit)} credit. A refund gives money back and brings the balance toward zero.</p>
      <PatientSelect patientId={patientId} family={family} />
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="label" htmlFor="ref-amount">Amount</label>
          <input id="ref-amount" name="amount" className="input" inputMode="decimal" defaultValue={(credit / 100).toFixed(2)} required />
        </div>
        <div>
          <label className="label" htmlFor="ref-date">Date</label>
          <input id="ref-date" name="postedOn" type="date" className="input" defaultValue={today} required />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="label" htmlFor="ref-method">Paid back by</label>
          <select id="ref-method" name="method" className="input">
            <option value="check">Check</option>
            <option value="card">Card (to original)</option>
            <option value="cash">Cash</option>
            <option value="other">Other</option>
          </select>
        </div>
        <div>
          <label className="label" htmlFor="ref-reference">Check # / ref</label>
          <input id="ref-reference" name="reference" className="input" />
        </div>
      </div>
      <div>
        <label className="label" htmlFor="ref-reason">Note</label>
        <input id="ref-reason" name="reason" className="input" placeholder="e.g. insurance paid more than estimated" />
      </div>
      {state && !state.ok && <p className="text-[13px] text-danger">{state.error}</p>}
      {state?.ok && <p className="text-[13px] text-accent">Refund posted.</p>}
      <button className="btn btn-primary" disabled={pending}>{pending ? "Posting…" : "Post refund"}</button>
    </form>
  );
}
