"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { printCollectionLetters } from "@/app/collection-actions";
import type { CollectionView } from "@/db/collections";
import { LETTER_KEYS, LETTER_LABEL, STAGE_LABEL, type LetterKey, type PromiseStatus, type Stage } from "@/lib/collections";
import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";

export type CollectionItem = {
  guarantorId: number;
  name: string;
  chartNo: string;
  phone: string | null;
  balanceCents: number;
  aging: { current: number; d31_60: number; d61_90: number; over90: number };
  pastDueCents: number;
  lastPayment: { on: string; cents: number } | null;
  lastStatement: string | null;
  reason: string | null;
  plan: { id: number; pastDueCents: number; late: boolean } | null;
  stage: Stage | null;
  nextActionOn: string | null;
  promise: PromiseStatus | null;
  promiseCents: number | null;
  promiseOn: string | null;
  agencyName: string | null;
  sentToAgencyOn: string | null;
  writtenOffCents: number;
  updatedOn: string | null;
};

const PROMISE: Record<PromiseStatus, string> = { open: "text-ink", kept: "text-accent", broken: "font-medium text-danger" };

export function CollectionTable({ view, items, today, canPost }: { view: CollectionView; items: CollectionItem[]; today: string; canPost: boolean }) {
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [letter, setLetter] = useState<LetterKey>(view === "working" ? "past_due" : "reminder");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const selectable = canPost && (view === "due" || view === "working");
  const all = items.length > 0 && items.every((i) => picked.has(i.guarantorId));

  function toggle(id: number) {
    const next = new Set(picked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPicked(next);
  }

  function print() {
    start(async () => {
      const r = await printCollectionLetters({ guarantorIds: [...picked], letter });
      if (!r.ok) return setError(r.error);
      setError(null);
      setPicked(new Set());
      window.open(r.url, "_blank");
    });
  }

  const lastPay = (i: CollectionItem) => (i.lastPayment ? <>{money(i.lastPayment.cents)} <span className="text-muted">{formatDate(i.lastPayment.on)}</span></> : <span className="text-muted">Never</span>);
  const account = (i: CollectionItem) => (
    <>
      <Link className="font-medium hover:underline" href={`/billing/collections/${i.guarantorId}`}>{i.name}</Link>
      <span className="ml-1 text-xs text-muted">#{i.chartNo}</span>
      {i.phone && <div className="text-[11px] text-muted">{i.phone}</div>}
    </>
  );

  return (
    <>
      {selectable && (
        <div className="flex flex-wrap items-center gap-2 border-b border-line bg-bg px-4 py-2 text-[13px]">
          <span className="text-muted">{picked.size ? `${picked.size} picked` : "Pick accounts to print letters"}</span>
          <select aria-label="Letter" className="input w-auto py-1" value={letter} onChange={(e) => setLetter(e.target.value as LetterKey)}>
            {LETTER_KEYS.map((k) => <option key={k} value={k}>{LETTER_LABEL[k]}</option>)}
          </select>
          <button className="btn btn-sm" disabled={pending || !picked.size} onClick={print}>{pending ? "Preparing…" : `Print ${picked.size || ""} letter${picked.size === 1 ? "" : "s"}`}</button>
          {letter === "final" && picked.size > 0 && <span className="text-xs text-warn">A final notice moves the account to Final notice.</span>}
          {error && <span className="text-xs text-danger">{error}</span>}
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              {selectable && (
                <th className="w-8">
                  <input type="checkbox" aria-label="Pick all" checked={all} onChange={() => setPicked(all ? new Set() : new Set(items.map((i) => i.guarantorId)))} />
                </th>
              )}
              <th>Account</th>
              {view === "due" && <><th className="text-right">Balance</th><th className="text-right">31–60</th><th className="text-right">61–90</th><th className="text-right">90+</th><th>Last payment</th><th>Why</th></>}
              {view === "working" && <><th>Stage</th><th>Follow up</th><th>Promise</th><th className="text-right">Balance</th><th className="text-right">90+</th><th>Last payment</th></>}
              {view === "agency" && <><th>Agency</th><th>Sent</th><th className="text-right">Written off</th><th className="text-right">Balance</th></>}
              {view === "closed" && <><th>Closed</th><th className="text-right">Balance</th><th>Last payment</th></>}
            </tr>
          </thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.guarantorId}>
                {selectable && (
                  <td><input type="checkbox" aria-label={`Pick ${i.name}`} checked={picked.has(i.guarantorId)} onChange={() => toggle(i.guarantorId)} /></td>
                )}
                <td>{account(i)}</td>
                {view === "due" && (
                  <>
                    <td className="text-right font-medium tabular-nums">{money(i.balanceCents)}</td>
                    <td className="text-right tabular-nums">{money(i.aging.d31_60)}</td>
                    <td className="text-right tabular-nums">{money(i.aging.d61_90)}</td>
                    <td className={`text-right tabular-nums ${i.aging.over90 ? "font-medium text-danger" : ""}`}>{money(i.aging.over90)}</td>
                    <td className="whitespace-nowrap text-[12px]">{lastPay(i)}</td>
                    <td className="text-[12px]">
                      {i.plan ? <Link className="text-danger underline" href={`/billing/plans/${i.plan.id}`}>{i.reason}</Link> : i.reason}
                      {i.stage === "closed" && <span className="ml-1 text-muted">(closed before)</span>}
                    </td>
                  </>
                )}
                {view === "working" && (
                  <>
                    <td className="text-[12px]">{STAGE_LABEL[i.stage!]}</td>
                    <td className={`whitespace-nowrap text-[12px] ${i.nextActionOn && i.nextActionOn <= today ? "font-medium text-danger" : ""}`}>{i.nextActionOn ? formatDate(i.nextActionOn) : <span className="text-muted">—</span>}</td>
                    <td className={`whitespace-nowrap text-[12px] ${i.promise ? PROMISE[i.promise] : ""}`}>
                      {i.promise ? <>{money(i.promiseCents!)} by {formatDate(i.promiseOn!)} · {i.promise}</> : <span className="text-muted">—</span>}
                    </td>
                    <td className="text-right font-medium tabular-nums">{money(i.balanceCents)}</td>
                    <td className={`text-right tabular-nums ${i.aging.over90 ? "text-danger" : ""}`}>{money(i.aging.over90)}</td>
                    <td className="whitespace-nowrap text-[12px]">{lastPay(i)}</td>
                  </>
                )}
                {view === "agency" && (
                  <>
                    <td>{i.agencyName}</td>
                    <td className="whitespace-nowrap">{formatDate(i.sentToAgencyOn)}</td>
                    <td className="text-right tabular-nums">{money(i.writtenOffCents)}</td>
                    <td className="text-right tabular-nums">{money(i.balanceCents)}</td>
                  </>
                )}
                {view === "closed" && (
                  <>
                    <td className="whitespace-nowrap">{formatDate(i.updatedOn)}</td>
                    <td className="text-right tabular-nums">{money(i.balanceCents)}</td>
                    <td className="whitespace-nowrap text-[12px]">{lastPay(i)}</td>
                  </>
                )}
              </tr>
            ))}
            {!items.length && (
              <tr>
                <td colSpan={9} className="py-8 text-center text-muted">
                  {view === "due" ? "No accounts are past due." : view === "working" ? "Nobody is being worked right now." : view === "agency" ? "No accounts at a collection agency." : "No closed accounts."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
