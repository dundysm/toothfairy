"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { createDeposit } from "@/app/billing-actions";
import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";

type P = { id: number; source: string; method: string; reference: string | null; amountCents: number; receivedOn: string; payer: string };

const ORDER = ["check", "cash", "eft", "card", "other"];
const LABEL: Record<string, string> = { check: "Checks", cash: "Cash", eft: "EFT / ACH", card: "Card", other: "Other" };
// what usually goes to the bank on a paper slip; card and EFT settle on their own
const DEFAULT_ON = new Set(["check", "cash"]);

export function DepositBuilder({ payments, today }: { payments: P[]; today: string }) {
  const router = useRouter();
  const [picked, setPicked] = useState<Set<number>>(() => new Set(payments.filter((p) => DEFAULT_ON.has(p.method)).map((p) => p.id)));
  const [depositedOn, setDepositedOn] = useState(today);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const groups = useMemo(() => {
    const m = new Map<string, P[]>();
    for (const p of payments) m.set(p.method, [...(m.get(p.method) ?? []), p]);
    return [...m.entries()].sort((a, b) => ORDER.indexOf(a[0]) - ORDER.indexOf(b[0]));
  }, [payments]);
  const total = payments.filter((p) => picked.has(p.id)).reduce((a, p) => a + p.amountCents, 0);

  const toggle = (ids: number[], on: boolean) => {
    const next = new Set(picked);
    for (const i of ids) {
      if (on) next.add(i);
      else next.delete(i);
    }
    setPicked(next);
  };

  function submit() {
    start(async () => {
      const r = await createDeposit({ paymentIds: [...picked], depositedOn, note });
      if (!r.ok) return setError(r.error);
      setError(null);
      router.push(`/billing/deposits/${r.id}`);
    });
  }

  return (
    <section className="card overflow-hidden">
      <div className="flex flex-wrap items-end gap-3 border-b border-line px-4 py-3">
        <div>
          <h2 className="text-[13px] font-semibold">Not yet deposited</h2>
          <p className="text-xs text-muted">{payments.length} payment{payments.length === 1 ? "" : "s"} received and not on a deposit. Checks and cash are pre-selected.</p>
        </div>
        <div className="ml-auto flex items-end gap-2">
          <div>
            <label className="label" htmlFor="depositedOn">Deposit date</label>
            <input id="depositedOn" type="date" className="input" value={depositedOn} onChange={(e) => setDepositedOn(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="note">Note</label>
            <input id="note" className="input w-48" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Bank / bag #" />
          </div>
          <button className="btn btn-primary" disabled={pending || !picked.size} onClick={submit}>
            {pending ? "Saving…" : picked.size ? `Deposit ${picked.size} · ${money(total)}` : "Pick payments"}
          </button>
        </div>
      </div>
      {error && <p className="px-4 pt-2 text-[13px] text-danger">{error}</p>}
      <table className="table">
        <thead>
          <tr><th className="w-8" /><th>Received</th><th>From</th><th>Payer</th><th>Reference</th><th className="text-right">Amount</th></tr>
        </thead>
        {groups.map(([method, list]) => {
          const ids = list.map((p) => p.id);
          const all = ids.every((i) => picked.has(i));
          const sub = list.reduce((a, p) => a + p.amountCents, 0);
          return (
            <tbody key={method}>
              <tr className="bg-bg">
                <td><input type="checkbox" aria-label={`All ${LABEL[method] ?? method}`} checked={all} onChange={(e) => toggle(ids, e.target.checked)} /></td>
                <td colSpan={4} className="text-xs font-semibold">{LABEL[method] ?? method} ({list.length})</td>
                <td className="text-right text-xs font-semibold tabular-nums">{money(sub)}</td>
              </tr>
              {list.map((p) => (
                <tr key={p.id}>
                  <td><input type="checkbox" aria-label={`Payment ${p.id}`} checked={picked.has(p.id)} onChange={(e) => toggle([p.id], e.target.checked)} /></td>
                  <td className="whitespace-nowrap">{formatDate(p.receivedOn)}</td>
                  <td className="text-xs capitalize">{p.source}</td>
                  <td>{p.payer}</td>
                  <td className="text-xs">{p.reference ?? ""}</td>
                  <td className="text-right tabular-nums">{money(p.amountCents)}</td>
                </tr>
              ))}
            </tbody>
          );
        })}
        {!payments.length && (
          <tbody><tr><td colSpan={6} className="py-6 text-center text-muted">Everything received has been deposited.</td></tr></tbody>
        )}
      </table>
    </section>
  );
}
