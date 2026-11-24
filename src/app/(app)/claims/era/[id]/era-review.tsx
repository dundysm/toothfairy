"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { postRemittance, setRemittanceDone } from "@/app/era-actions";
import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";
import { carcText, CLAIM_STATUS_LABEL, type Cas } from "@/lib/x12-835";

type Line = { code: string; feeCents: number; paidCents: number; writeoffCents: number | null; deductibleCents: number | null; patientCents: number | null; denialReason: string | null; adjustments: Cas[]; remarks: string[] };
type Claim = {
  index: number;
  claimId: number | null;
  patientName: string;
  patientControl: string;
  status: string;
  payerClaimNumber: string | null;
  chargeCents: number;
  paidCents: number;
  patientRespCents: number;
  state: "ready" | "posted_here" | "posted_before" | "attention";
  problem: string | null;
  warnings: string[];
  remarks: string[];
  lines: Line[];
};

const STATE: Record<Claim["state"], { label: string; cls: string }> = {
  ready: { label: "Ready to post", cls: "bg-accent-soft text-accent" },
  posted_here: { label: "Posted", cls: "bg-emerald-50 text-emerald-700" },
  posted_before: { label: "Already posted", cls: "bg-slate-100 text-slate-600" },
  attention: { label: "Needs you", cls: "bg-warn-soft text-warn" },
};

export function EraReview({ remittanceId, status, paidOn, canPost, claims }: { remittanceId: number; status: "open" | "done"; paidOn: string; canPost: boolean; claims: Claim[] }) {
  const ready = claims.filter((c) => c.state === "ready");
  const [skip, setSkip] = useState<Set<number>>(new Set());
  const [open, setOpen] = useState<Set<number>>(new Set(claims.filter((c) => c.state === "attention").map((c) => c.index)));
  const [msg, setMsg] = useState<{ ok: boolean; text: string; failed?: string[] } | null>(null);
  const [pending, start] = useTransition();
  const picked = ready.filter((c) => !skip.has(c.index));
  const total = picked.reduce((a, c) => a + c.paidCents, 0);

  function post() {
    start(async () => {
      const r = await postRemittance(remittanceId, picked.map((c) => c.index));
      if (!r.ok) return setMsg({ ok: false, text: r.error });
      setMsg({ ok: !r.failed?.length, text: `Posted ${r.posted} claim${r.posted === 1 ? "" : "s"} (${money(r.paidCents ?? 0)})`, failed: r.failed });
      setSkip(new Set());
    });
  }

  const toggle = (set: Set<number>, i: number) => {
    const n = new Set(set);
    if (n.has(i)) n.delete(i);
    else n.add(i);
    return n;
  };

  return (
    <section className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-2.5">
        <h2 className="text-[13px] font-semibold">Claims</h2>
        <span className="text-xs text-muted">
          {ready.length} ready · {claims.filter((c) => c.state === "attention").length} need you · {claims.filter((c) => c.state.startsWith("posted")).length} posted
        </span>
        {canPost && ready.length > 0 && (
          <button className="btn btn-primary btn-sm ml-auto" disabled={pending || !picked.length} onClick={post}>
            {pending ? "Posting…" : `Post ${picked.length} claim${picked.length === 1 ? "" : "s"} · ${money(total)}`}
          </button>
        )}
        {canPost && !ready.length && (
          <button
            className="btn btn-sm ml-auto"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await setRemittanceDone(remittanceId, status !== "done");
                if (!r.ok) setMsg({ ok: false, text: r.error });
              })
            }
          >
            {status === "done" ? "Reopen" : "Mark done"}
          </button>
        )}
      </div>
      {ready.length > 0 && <p className="border-b border-line bg-bg px-4 py-1.5 text-[12px] text-muted">Payments post dated {formatDate(paidOn)} with the trace number as the reference.</p>}
      {msg && (
        <div className={`px-4 pt-2 text-[13px] ${msg.ok ? "text-accent" : "text-danger"}`}>
          {msg.text}
          {msg.failed?.map((f) => <div key={f} className="text-danger">{f}</div>)}
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th className="w-8" />
              <th>Patient</th>
              <th>Claim</th>
              <th>Payer says</th>
              <th className="text-right">Billed</th>
              <th className="text-right">Paid</th>
              <th className="text-right">Patient</th>
              <th />
            </tr>
          </thead>
          {claims.map((c) => {
            const expanded = open.has(c.index);
            return (
              <tbody key={c.index} className="border-b border-line">
                <tr className="cursor-pointer" onClick={() => setOpen(toggle(open, c.index))}>
                  <td onClick={(e) => e.stopPropagation()}>
                    {c.state === "ready" && canPost && <input type="checkbox" aria-label={`Post claim ${c.patientControl}`} checked={!skip.has(c.index)} onChange={() => setSkip(toggle(skip, c.index))} />}
                  </td>
                  <td className="font-medium">{c.patientName || "—"}</td>
                  <td className="text-[12px]">
                    {c.claimId ? <Link className="underline" href={`/claims/${c.claimId}`} onClick={(e) => e.stopPropagation()}>#{c.claimId}</Link> : <span className="text-muted">#{c.patientControl}</span>}
                    {c.payerClaimNumber && <div className="text-[11px] text-muted">payer {c.payerClaimNumber}</div>}
                  </td>
                  <td className="text-[12px]">{CLAIM_STATUS_LABEL[c.status] ?? `Status ${c.status}`}</td>
                  <td className="text-right tabular-nums">{money(c.chargeCents)}</td>
                  <td className="text-right font-medium tabular-nums">{money(c.paidCents)}</td>
                  <td className="text-right tabular-nums">{money(c.patientRespCents)}</td>
                  <td className="whitespace-nowrap text-right">
                    <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${STATE[c.state].cls}`}>{STATE[c.state].label}</span>
                    <span className="ml-2 text-xs text-muted">{expanded ? "▾" : "▸"}</span>
                  </td>
                </tr>
                {(c.problem || c.warnings.length > 0) && (
                  <tr>
                    <td />
                    <td colSpan={7} className="pt-0 text-[12px]">
                      {c.problem && <div className="text-warn">{c.problem}</div>}
                      {c.warnings.map((w) => <div key={w} className="text-muted">⚠ {w}</div>)}
                    </td>
                  </tr>
                )}
                {expanded && (
                  <tr>
                    <td />
                    <td colSpan={7} className="pt-0">
                      <table className="w-full text-[12px]">
                        <thead className="text-muted">
                          <tr><th className="py-1 text-left font-medium">Code</th><th className="text-right font-medium">Fee</th><th className="text-right font-medium">Paid</th><th className="text-right font-medium">Write-off</th><th className="text-right font-medium">Deductible</th><th className="text-right font-medium">Patient</th><th className="pl-4 text-left font-medium">Payer&apos;s reasons</th></tr>
                        </thead>
                        <tbody>
                          {c.lines.map((l, i) => (
                            <tr key={i} className="border-t border-line align-top">
                              <td className="py-1 font-mono">{l.code}</td>
                              <td className="text-right tabular-nums">{money(l.feeCents)}</td>
                              <td className="text-right tabular-nums">{money(l.paidCents)}</td>
                              <td className="text-right tabular-nums">{l.writeoffCents == null ? "—" : money(l.writeoffCents)}</td>
                              <td className="text-right tabular-nums">{l.deductibleCents == null ? "—" : money(l.deductibleCents)}</td>
                              <td className="text-right tabular-nums">{l.patientCents == null ? "—" : money(l.patientCents)}</td>
                              <td className="pl-4">
                                {l.adjustments.map((a, j) => (
                                  <div key={j}>
                                    <span className="font-mono">{a.group}-{a.reason}</span> {money(a.cents)} · {carcText(a.reason)}
                                  </div>
                                ))}
                                {l.remarks.length > 0 && <div className="text-muted">Remarks {l.remarks.join(", ")}</div>}
                                {l.denialReason && <div className="text-danger">Denied</div>}
                              </td>
                            </tr>
                          ))}
                          {!c.lines.length && <tr><td colSpan={7} className="py-1 text-muted">No line detail.</td></tr>}
                        </tbody>
                      </table>
                      {c.remarks.length > 0 && <p className="mt-1 text-[11px] text-muted">Claim remarks: {c.remarks.join(", ")}</p>}
                    </td>
                  </tr>
                )}
              </tbody>
            );
          })}
        </table>
      </div>
    </section>
  );
}
