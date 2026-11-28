"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
  correctClaim,
  createSecondaryClaim,
  markClaimAccepted,
  markClaimSent,
  postClaimPayment,
  recordPredetermination,
  rejectClaim,
  resendClaim,
  takeBackPayment,
  undoClaimPayment,
  voidClaim,
  type ClaimResult,
} from "@/app/claim-actions";
import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";

type Line = {
  id: number;
  code: string;
  description: string;
  where: string;
  serviceDate: string | null;
  feeCents: number;
  expectedCents: number;
  priorPaidCents: number | null;
  paidCents: number | null;
  writeoffCents: number | null;
  deductibleCents: number | null;
  denialReason: string | null;
  approvedCents: number | null;
};

type Totals = { fee: number; expected: number; paid: number; writeoff: number; approved: number; prior: number };
type Options = { correct: boolean; rejected: boolean; resend: boolean; cancellation: boolean; cancellationReady: boolean };
type Original = { id: number; status: string; paidCents: number; writeoffCents: number; recoupedOn: string | null };

const dollars = (c: number) => (c / 100).toFixed(2);

export function ClaimWorkbench(props: {
  claimId: number;
  status: string;
  kind: "claim" | "predetermination";
  today: string;
  canManage: boolean;
  canPost: boolean;
  canCreateSecondary: boolean;
  hasErrors: boolean;
  lines: Line[];
  totals: Totals;
  adjudicated: boolean;
  options: Options;
  takeBack: { paidCents: number; writeoffCents: number } | null;
  original: Original | null;
  payerClaimNumber: string | null;
  hideTable: boolean;
}) {
  const { claimId, status, kind, today, canManage, canPost, canCreateSecondary, hasErrors, lines, totals, adjudicated, options, takeBack, original, payerClaimNumber, hideTable } = props;
  const router = useRouter();
  const [mode, setMode] = useState<"none" | "post" | "predet">("none");
  const [error, setError] = useState<{ msg: string; issues?: string[] } | null>(null);
  const [pending, start] = useTransition();
  const isPredet = kind === "predetermination";
  const hasPrior = lines.some((l) => l.priorPaidCents != null);

  function run(fn: () => Promise<ClaimResult>, opts: { confirm?: string; onOk?: (r: ClaimResult & { ok: true }) => void } = {}) {
    if (opts.confirm && !confirm(opts.confirm)) return;
    start(async () => {
      const r = await fn();
      if (!r.ok) return setError({ msg: r.error, issues: r.issues });
      setError(null);
      setMode("none");
      opts.onOk?.(r);
    });
  }

  return (
    <>
      {canManage && (
        <div className="flex flex-wrap items-center gap-2">
          {status === "draft" && (
            <>
              <button className="btn btn-primary btn-sm" disabled={pending || hasErrors} onClick={() => run(() => markClaimSent(claimId, "electronic"))} title={hasErrors ? "Fix the problems first" : ""}>
                Mark sent electronically
              </button>
              <button className="btn btn-sm" disabled={pending} onClick={() => run(() => markClaimSent(claimId, "paper"))}>Mark sent on paper</button>
            </>
          )}
          {status === "sent" && (
            <button
              className="btn btn-sm"
              disabled={pending}
              onClick={() => {
                const n = prompt("Payer claim number (optional):") ?? "";
                run(() => markClaimAccepted(claimId, n));
              }}
            >
              Payer accepted it
            </button>
          )}
          {!isPredet && ["sent", "accepted"].includes(status) && canPost && (
            <button className="btn btn-primary btn-sm" disabled={pending} onClick={() => setMode(mode === "post" ? "none" : "post")}>Post EOB payment</button>
          )}
          {isPredet && ["sent", "accepted", "received"].includes(status) && (
            <button className="btn btn-primary btn-sm" disabled={pending} onClick={() => setMode(mode === "predet" ? "none" : "predet")}>
              {status === "received" ? "Edit result" : "Record result"}
            </button>
          )}
          {canCreateSecondary && (
            <button className="btn btn-primary btn-sm" disabled={pending} onClick={() => run(() => createSecondaryClaim(claimId), { onOk: (r) => r.id && router.push(`/claims/${r.id}`) })}>
              Create secondary claim
            </button>
          )}
          {adjudicated && canPost && (
            <button className="btn btn-sm" disabled={pending} onClick={() => run(() => undoClaimPayment(claimId), { confirm: "Undo this payment? Its ledger entries will be reversed and the claim goes back to Sent." })}>
              Undo payment
            </button>
          )}
          {options.correct && (
            <button
              className="btn btn-sm"
              disabled={pending}
              onClick={() =>
                run(() => correctClaim(claimId), {
                  confirm: "Start a corrected claim? It copies this claim so you can fix it, and goes to the payer as a replacement. This claim stays as it is until the correction is sent.",
                  onOk: (r) => r.id && router.push(`/claims/${r.id}`),
                })
              }
              title="Wrong tooth, surface, date or a missing procedure on a claim the payer already has"
            >
              Correct claim
            </button>
          )}
          {options.rejected && (
            <button
              className="btn btn-sm"
              disabled={pending}
              onClick={() => {
                const why = prompt("Rejected before the payer took it in? Enter the reason from the rejection report — the claim goes back to Draft to fix and send again:");
                if (why) run(() => rejectClaim(claimId, why));
              }}
            >
              Rejected — fix it
            </button>
          )}
          {options.resend && (
            <button className="btn btn-sm" disabled={pending} onClick={() => run(() => resendClaim(claimId), { confirm: "Record that you sent this claim again? Print it or download the 837D again to send it." })}>
              Sent it again
            </button>
          )}
          {takeBack && canPost && (
            <button
              className="btn btn-sm"
              disabled={pending}
              onClick={() => run(() => takeBackPayment(claimId, today), { confirm: `Record that the payer took back its ${money(takeBack.paidCents)} payment on this claim today? The payment${takeBack.writeoffCents ? " and its write-off" : ""} will be reversed in the ledger.` })}
            >
              Payer took back payment
            </button>
          )}
          <div className="ml-auto flex gap-2">
            <Link className="btn btn-sm" href={`/claims/${claimId}/print`}>Print claim</Link>
            {status !== "void" && <a className="btn btn-sm" href={`/claims/${claimId}/837`}>Download 837D</a>}
            {options.cancellation && options.cancellationReady && (
              <a className="btn btn-sm" href={`/claims/${claimId}/837?cancel=1`} title="Tells the payer to cancel this claim (837D frequency 8)">Download cancellation 837D</a>
            )}
            {["draft", "sent", "accepted"].includes(status) && (
              <button
                className="btn btn-sm btn-danger"
                disabled={pending}
                onClick={() =>
                  run(() => voidClaim(claimId), {
                    confirm:
                      original && status === "draft"
                        ? `Discard this corrected claim? Claim #${original.id} stays as it is.`
                        : status === "draft"
                          ? "Void this claim? The procedures go back to Not yet billed."
                          : "Void this claim? The procedures go back to Not yet billed. The payer still has it — if it went out electronically you can then download a cancellation for the payer; otherwise call them.",
                  })
                }
              >
                {original && status === "draft" ? "Discard" : "Void"}
              </button>
            )}
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-[13px] text-danger">
          {error.msg}
          {error.issues && <ul className="mt-1 list-disc pl-5">{error.issues.map((i) => <li key={i}>{i}</li>)}</ul>}
        </div>
      )}

      {options.cancellation && !options.cancellationReady && canManage && (
        <p className="text-[12px] text-muted">This claim went out electronically. To cancel it with the payer electronically, Toothfairy needs the payer&apos;s claim number (from the EOB or acceptance report). Without it, call the payer.</p>
      )}

      {mode === "post" ? (
        <PaymentForm claimId={claimId} lines={lines} today={today} pending={pending} payerClaimNumber={payerClaimNumber} original={original} onSubmit={(input) => run(() => postClaimPayment(input))} onCancel={() => setMode("none")} />
      ) : mode === "predet" ? (
        <PredetForm claimId={claimId} lines={lines} pending={pending} onSubmit={(input) => run(() => recordPredetermination(input))} onCancel={() => setMode("none")} />
      ) : hideTable ? null : (
        <section className="card overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <th>#</th>
                <th>Code</th>
                <th>Description</th>
                <th>Tooth</th>
                {!isPredet && <th>Service date</th>}
                <th className="text-right">Fee</th>
                {hasPrior && <th className="text-right">Primary paid</th>}
                <th className="text-right">Expected</th>
                {isPredet ? <th className="text-right">Approved</th> : (
                  <>
                    <th className="text-right">Paid</th>
                    <th className="text-right">Write-off</th>
                    <th className="text-right">Deductible</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={l.id}>
                  <td className="text-muted">{i + 1}</td>
                  <td className="font-mono text-xs">{l.code}</td>
                  <td>
                    {l.description}
                    {l.denialReason && <div className="text-[11px] text-danger">Denied: {l.denialReason}</div>}
                  </td>
                  <td className="font-mono">{l.where}</td>
                  {!isPredet && <td className="whitespace-nowrap">{formatDate(l.serviceDate)}</td>}
                  <td className="text-right tabular-nums">{money(l.feeCents)}</td>
                  {hasPrior && <td className="text-right tabular-nums">{money(l.priorPaidCents ?? 0)}</td>}
                  <td className="text-right tabular-nums text-muted">{money(l.expectedCents)}</td>
                  {isPredet ? (
                    <td className="text-right font-medium tabular-nums">{l.approvedCents != null ? money(l.approvedCents) : ""}</td>
                  ) : (
                    <>
                      <td className="text-right font-medium tabular-nums">{l.paidCents != null ? money(l.paidCents) : ""}</td>
                      <td className="text-right tabular-nums">{l.writeoffCents != null ? money(l.writeoffCents) : ""}</td>
                      <td className="text-right tabular-nums">{l.deductibleCents != null ? money(l.deductibleCents) : ""}</td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="font-semibold">
                <td colSpan={isPredet ? 4 : 5} className="text-right">Total</td>
                <td className="text-right tabular-nums">{money(totals.fee)}</td>
                {hasPrior && <td className="text-right tabular-nums">{money(totals.prior)}</td>}
                <td className="text-right tabular-nums text-muted">{money(totals.expected)}</td>
                {isPredet ? (
                  <td className="text-right tabular-nums">{status === "received" ? money(totals.approved) : ""}</td>
                ) : (
                  <>
                    <td className="text-right tabular-nums">{adjudicated ? money(totals.paid) : ""}</td>
                    <td className="text-right tabular-nums">{adjudicated ? money(totals.writeoff) : ""}</td>
                    <td />
                  </>
                )}
              </tr>
              {adjudicated && (
                <tr>
                  <td colSpan={12} className="text-right text-[13px]">
                    Patient responsibility on this claim: <strong>{money(totals.fee - totals.paid - totals.writeoff - totals.prior)}</strong>
                    {totals.paid !== totals.expected && (
                      <span className={`ml-3 ${totals.paid < totals.expected ? "text-danger" : "text-accent"}`}>
                        ({totals.paid < totals.expected ? "under" : "over"} estimate by {money(Math.abs(totals.paid - totals.expected))})
                      </span>
                    )}
                  </td>
                </tr>
              )}
            </tfoot>
          </table>
        </section>
      )}
    </>
  );
}

function PaymentForm(props: {
  claimId: number;
  lines: Line[];
  today: string;
  pending: boolean;
  payerClaimNumber: string | null;
  original: Original | null;
  onSubmit: (input: Parameters<typeof postClaimPayment>[0]) => void;
  onCancel: () => void;
}) {
  const { claimId, lines, today, pending, original, onSubmit, onCancel } = props;
  const [paidOn, setPaidOn] = useState(today);
  const [reference, setReference] = useState("");
  const [payerNum, setPayerNum] = useState(props.payerClaimNumber ?? "");
  const canRecoup = !!original && original.status === "replaced" && !original.recoupedOn && original.paidCents + original.writeoffCents > 0;
  const [recoup, setRecoup] = useState(canRecoup);
  const [method, setMethod] = useState("eft");
  const [rows, setRows] = useState(() =>
    Object.fromEntries(lines.map((l) => [l.id, { paid: dollars(l.expectedCents), writeoff: "", deductible: "", denialReason: "" }])),
  );
  const set = (id: number, k: "paid" | "writeoff" | "deductible" | "denialReason", v: string) => setRows((r) => ({ ...r, [id]: { ...r[id], [k]: v } }));
  const n = (v: string) => Math.round((Number(v.replace(/[$,]/g, "")) || 0) * 100);
  const totalPaid = lines.reduce((a, l) => a + n(rows[l.id].paid), 0);
  const totalWo = lines.reduce((a, l) => a + n(rows[l.id].writeoff), 0);

  return (
    <form
      className="card flex flex-col gap-3 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({ claimId, paidOn, reference, method, payerClaimNumber: payerNum, recoupOriginal: canRecoup && recoup, lines: lines.map((l) => ({ lineId: l.id, ...rows[l.id] })) });
      }}
    >
      <h2 className="text-[13px] font-semibold">Post payment from the EOB</h2>
      <p className="text-xs text-muted">Enter what the payer paid on each line. Put the PPO contractual amount in write-off. Enter 0 and a reason for denied lines.</p>
      <div className="flex gap-3">
        <div>
          <label className="label" htmlFor="paidOn">Payment date</label>
          <input id="paidOn" type="date" className="input" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} required />
        </div>
        <div>
          <label className="label" htmlFor="pmethod">Paid by</label>
          <select id="pmethod" className="input" value={method} onChange={(e) => setMethod(e.target.value)}>
            <option value="eft">EFT</option>
            <option value="check">Check</option>
            <option value="card">Virtual card</option>
            <option value="other">Other</option>
          </select>
        </div>
        <div className="flex-1">
          <label className="label" htmlFor="ref">{method === "check" ? "Check #" : "EFT trace / reference"}</label>
          <input id="ref" className="input" value={reference} onChange={(e) => setReference(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="pcn">Payer claim #</label>
          <input id="pcn" className="input w-40 font-mono" value={payerNum} onChange={(e) => setPayerNum(e.target.value)} placeholder="from the EOB" />
        </div>
      </div>
      {canRecoup && original && (
        <label className="flex items-start gap-2 rounded-md bg-bg px-3 py-2 text-[13px]">
          <input type="checkbox" className="mt-0.5" checked={recoup} onChange={(e) => setRecoup(e.target.checked)} />
          <span>
            The payer took back the {money(original.paidCents)} it paid on the original claim #{original.id}
            {original.writeoffCents ? ` (its ${money(original.writeoffCents)} write-off is reversed too)` : ""}. Enter the full amounts for this corrected claim below.
            <span className="block text-[12px] text-muted">Untick if the EOB only shows the difference, and post just that.</span>
          </span>
        </label>
      )}
      <div className="overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th>Code</th>
              <th className="text-right">Fee</th>
              <th className="text-right">Expected</th>
              <th>Paid</th>
              <th>Write-off</th>
              <th>Deductible</th>
              <th>Denial reason</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.id}>
                <td className="font-mono text-xs">{l.code} <span className="text-muted">{l.where}</span></td>
                <td className="text-right tabular-nums">{money(l.feeCents)}</td>
                <td className="text-right tabular-nums text-muted">{money(l.expectedCents)}</td>
                <td><input className="input w-24 py-1 text-right" inputMode="decimal" value={rows[l.id].paid} onChange={(e) => set(l.id, "paid", e.target.value)} aria-label={`${l.code} paid`} /></td>
                <td><input className="input w-24 py-1 text-right" inputMode="decimal" value={rows[l.id].writeoff} onChange={(e) => set(l.id, "writeoff", e.target.value)} aria-label={`${l.code} write-off`} /></td>
                <td><input className="input w-24 py-1 text-right" inputMode="decimal" value={rows[l.id].deductible} onChange={(e) => set(l.id, "deductible", e.target.value)} aria-label={`${l.code} deductible`} /></td>
                <td><input className="input w-48 py-1" value={rows[l.id].denialReason} onChange={(e) => set(l.id, "denialReason", e.target.value)} aria-label={`${l.code} denial reason`} placeholder="—" /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex items-center justify-end gap-4 text-[13px]">
        <span>Insurance payment <strong className="tabular-nums">{money(totalPaid)}</strong></span>
        <span>Write-off <strong className="tabular-nums">{money(totalWo)}</strong></span>
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
        <button className="btn btn-primary" disabled={pending}>{pending ? "Posting…" : "Post to ledger"}</button>
      </div>
    </form>
  );
}

function PredetForm(props: {
  claimId: number;
  lines: Line[];
  pending: boolean;
  onSubmit: (input: Parameters<typeof recordPredetermination>[0]) => void;
  onCancel: () => void;
}) {
  const { claimId, lines, pending, onSubmit, onCancel } = props;
  const [num, setNum] = useState("");
  const [vals, setVals] = useState(() => Object.fromEntries(lines.map((l) => [l.id, dollars(l.approvedCents ?? l.expectedCents)])));
  return (
    <form
      className="card flex flex-col gap-3 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({ claimId, payerClaimNumber: num, lines: lines.map((l) => ({ lineId: l.id, approved: vals[l.id] })) });
      }}
    >
      <h2 className="text-[13px] font-semibold">Record pre-authorization result</h2>
      <div className="w-64">
        <label className="label" htmlFor="pnum">Payer reference #</label>
        <input id="pnum" className="input" value={num} onChange={(e) => setNum(e.target.value)} />
      </div>
      <table className="table">
        <thead>
          <tr><th>Code</th><th className="text-right">Fee</th><th className="text-right">Our estimate</th><th>Approved</th></tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.id}>
              <td className="font-mono text-xs">{l.code} <span className="text-muted">{l.where}</span></td>
              <td className="text-right tabular-nums">{money(l.feeCents)}</td>
              <td className="text-right tabular-nums text-muted">{money(l.expectedCents)}</td>
              <td><input className="input w-28 py-1 text-right" inputMode="decimal" value={vals[l.id]} onChange={(e) => setVals((v) => ({ ...v, [l.id]: e.target.value }))} aria-label={`${l.code} approved`} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex justify-end gap-2">
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
        <button className="btn btn-primary" disabled={pending}>Save result</button>
      </div>
    </form>
  );
}
