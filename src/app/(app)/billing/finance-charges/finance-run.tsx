"use client";

import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { runFinanceCharges } from "@/app/collection-actions";
import type { FinanceRow } from "@/db/finance-charges";
import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";

export function FinanceRun({ rows, aprBps, afterDays, today, canRun, closed }: { rows: FinanceRow[]; aprBps: number; afterDays: number; today: string; canRun: boolean; closed: boolean }) {
  const charged = rows.filter((r) => !r.skip);
  const skipped = rows.filter((r) => r.skip);
  const [excluded, setExcluded] = useState<Set<number>>(new Set());
  const [showSkipped, setShowSkipped] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const picked = charged.filter((r) => !excluded.has(r.guarantorId));
  const total = picked.reduce((a, r) => a + r.chargeCents, 0);
  const month = formatDate(today, { month: "long", day: undefined });
  const skipCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of skipped) m.set(r.skip!, (m.get(r.skip!) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [skipped]);

  function run() {
    if (!confirm(`Post ${picked.length} finance charge${picked.length === 1 ? "" : "s"} totalling ${money(total)}, dated today?`)) return;
    start(async () => {
      const r = await runFinanceCharges(picked.map((p) => p.guarantorId));
      setMsg(r.ok ? { ok: true, text: `Posted ${r.count} finance charge${r.count === 1 ? "" : "s"} (${money(r.cents ?? 0)})` } : { ok: false, text: r.error });
    });
  }

  return (
    <section className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-2.5">
        <h2 className="text-[13px] font-semibold">{month} run</h2>
        <span className="text-xs text-muted">{(aprBps / 1200).toFixed(2)}% a month ({(aprBps / 100).toFixed(2)}% a year) on money older than {afterDays} days</span>
        {canRun && picked.length > 0 && (
          <button className="btn btn-primary btn-sm ml-auto" disabled={pending || !picked.length || closed} onClick={run} title={closed ? "Today is closed" : undefined}>
            {pending ? "Posting…" : `Post ${picked.length} charge${picked.length === 1 ? "" : "s"} · ${money(total)}`}
          </button>
        )}
      </div>
      {msg && <p className={`px-4 pt-2 text-[13px] ${msg.ok ? "text-accent" : "text-danger"}`}>{msg.text}</p>}
      <div className="overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              {canRun && <th className="w-8" />}
              <th>Account</th>
              <th className="text-right">Balance</th>
              <th className="text-right">Older than {afterDays} days</th>
              <th className="text-right">Charge</th>
            </tr>
          </thead>
          <tbody>
            {charged.map((r) => (
              <tr key={r.guarantorId} className={excluded.has(r.guarantorId) ? "text-muted" : ""}>
                {canRun && (
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Charge ${r.name}`}
                      checked={!excluded.has(r.guarantorId)}
                      onChange={() => {
                        const n = new Set(excluded);
                        if (n.has(r.guarantorId)) n.delete(r.guarantorId);
                        else n.add(r.guarantorId);
                        setExcluded(n);
                      }}
                    />
                  </td>
                )}
                <td><Link className="hover:underline" href={`/patients/${r.guarantorId}?tab=ledger`}>{r.name}</Link> <span className="text-xs text-muted">#{r.chartNo}</span></td>
                <td className="text-right tabular-nums">{money(r.balanceCents)}</td>
                <td className="text-right tabular-nums">{money(r.pastDueCents)}</td>
                <td className="text-right font-medium tabular-nums">{money(r.chargeCents)}</td>
              </tr>
            ))}
            {!charged.length && <tr><td colSpan={5} className="py-6 text-center text-muted">No account gets a finance charge this month.</td></tr>}
          </tbody>
        </table>
      </div>
      {skipped.length > 0 && (
        <div className="border-t border-line px-4 py-2 text-[12px] text-muted">
          <button className="underline" onClick={() => setShowSkipped(!showSkipped)}>{showSkipped ? "Hide" : "Show"} {skipped.length} skipped</button>
          {" — "}
          {skipCounts.map(([why, n], i) => <span key={why}>{why.toLowerCase()} {n}{i < skipCounts.length - 1 ? ", " : ""}</span>)}
          {showSkipped && (
            <ul className="mt-2 grid grid-cols-1 gap-x-6 gap-y-0.5 sm:grid-cols-2">
              {skipped.map((r) => (
                <li key={r.guarantorId} className="flex justify-between gap-2">
                  <Link className="hover:underline" href={`/patients/${r.guarantorId}?tab=ledger`}>{r.name}</Link>
                  <span>{r.skip}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
