"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { runStatements } from "@/app/billing-actions";
import { daysBetween, formatDate } from "@/lib/dates";
import { money, parseMoney } from "@/lib/money";
import type { StatementCandidate } from "@/server/billing";

export function StatementRun({ candidates, today, defaultMessage, dueDays }: { candidates: StatementCandidate[]; today: string; defaultMessage: string; dueDays: number }) {
  const router = useRouter();
  const [minDue, setMinDue] = useState("5.00");
  const [skipDays, setSkipDays] = useState("25");
  const [only90, setOnly90] = useState(false);
  const [message, setMessage] = useState(defaultMessage);
  const [excluded, setExcluded] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ sent: number; problems: string[] } | null>(null);
  const [pending, start] = useTransition();

  const min = parseMoney(minDue) ?? 0;
  const skip = Number(skipDays) || 0;
  const eligible = useMemo(
    () =>
      candidates.filter(
        (c) =>
          c.amountDueCents > 0 &&
          c.amountDueCents >= min &&
          (!c.lastStatement || daysBetween(c.lastStatement, today) >= skip) &&
          (!only90 || c.over90Cents > 0),
      ),
    [candidates, min, skip, only90, today],
  );
  const picked = eligible.filter((c) => !excluded.has(c.guarantorId));
  const total = picked.reduce((a, c) => a + c.amountDueCents, 0);
  const toSend = picked.filter((c) => c.delivery !== "print").length;
  const noAddress = picked.filter((c) => !c.hasAddress && c.delivery === "print").length;

  function run() {
    start(async () => {
      const r = await runStatements({ guarantorIds: picked.map((c) => c.guarantorId), message });
      if (!r.ok) return setError(r.error);
      setError(null);
      const printed = (r.count ?? 0) - (r.sent ?? 0);
      if (printed > 0) router.push(`/billing/statements/print?batch=${r.batch}`);
      else {
        setDone({ sent: r.sent ?? 0, problems: r.problems ?? [] });
        router.refresh();
      }
    });
  }

  return (
    <section className="card overflow-hidden">
      <div className="grid grid-cols-1 gap-3 border-b border-line px-4 py-3 lg:grid-cols-[auto_auto_auto_1fr_auto]">
        <div>
          <label className="label" htmlFor="minDue">Minimum amount due</label>
          <input id="minDue" className="input w-28" inputMode="decimal" value={minDue} onChange={(e) => setMinDue(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="skipDays">Skip if billed within (days)</label>
          <input id="skipDays" className="input w-28" inputMode="numeric" value={skipDays} onChange={(e) => setSkipDays(e.target.value)} />
        </div>
        <label className="mt-5 flex items-center gap-1.5 text-[13px]">
          <input type="checkbox" checked={only90} onChange={(e) => setOnly90(e.target.checked)} /> Only 90+ days
        </label>
        <div>
          <label className="label" htmlFor="message">Message on statements</label>
          <input id="message" className="input" value={message} onChange={(e) => setMessage(e.target.value)} placeholder="e.g. Thank you! Pay online or call us with questions." />
        </div>
        <div className="flex flex-col items-end justify-end gap-1">
          <button className="btn btn-primary" disabled={pending || !picked.length} onClick={run}>
            {pending ? "Generating…" : `Generate ${picked.length} statement${picked.length === 1 ? "" : "s"}`}
          </button>
          <span className="text-[11px] text-muted">{money(total)} due · payment due in {dueDays} days</span>
          {picked.length > 0 && <span className="text-[11px] text-muted">{toSend ? `${toSend} by email or text · ` : ""}{picked.length - toSend} to print</span>}
        </div>
      </div>
      {error && <p className="px-4 pt-2 text-[13px] text-danger">{error}</p>}
      {done && (
        <div className="px-4 pt-2 text-[13px]" role="status">
          <p className="text-accent">Sent {done.sent} statement{done.sent === 1 ? "" : "s"} by email or text. Nothing to print.</p>
          {done.problems.map((n) => <p key={n} className="text-warn">{n}</p>)}
        </div>
      )}
      {noAddress > 0 && <p className="px-4 pt-2 text-[12px] text-warn">{noAddress} account{noAddress === 1 ? " has" : "s have"} no complete mailing address — those statements will print without one.</p>}
      <table className="table">
        <thead>
          <tr>
            <th className="w-8" />
            <th>Guarantor</th>
            <th>Chart</th>
            <th className="text-right">Balance</th>
            <th className="text-right">Est. insurance</th>
            <th className="text-right">Amount due</th>
            <th className="text-right">90+</th>
            <th>Last statement</th>
            <th>Send by</th>
          </tr>
        </thead>
        <tbody>
          {eligible.map((c) => (
            <tr key={c.guarantorId} className={excluded.has(c.guarantorId) ? "text-muted" : ""}>
              <td>
                <input
                  type="checkbox"
                  aria-label={`Include ${c.name}`}
                  checked={!excluded.has(c.guarantorId)}
                  onChange={(e) => {
                    const next = new Set(excluded);
                    if (e.target.checked) next.delete(c.guarantorId);
                    else next.add(c.guarantorId);
                    setExcluded(next);
                  }}
                />
              </td>
              <td>
                <a className="hover:underline" href={`/patients/${c.guarantorId}?tab=ledger`}>{c.name}</a>
                {!c.hasAddress && <span className="chip ml-1.5 bg-bg text-warn">no address</span>}
              </td>
              <td className="text-xs">{c.chartNo}</td>
              <td className="text-right tabular-nums">{money(c.balanceCents)}</td>
              <td className="text-right tabular-nums text-muted">{c.pendingInsuranceCents ? money(c.pendingInsuranceCents) : ""}</td>
              <td className="text-right font-medium tabular-nums">{money(c.amountDueCents)}</td>
              <td className={`text-right tabular-nums ${c.over90Cents ? "text-danger" : "text-muted"}`}>{c.over90Cents ? money(c.over90Cents) : ""}</td>
              <td className="text-xs">{c.lastStatement ? formatDate(c.lastStatement) : "Never"}</td>
              <td className="text-xs">
                {c.delivery === "print" ? "Mail" : <span className="chip bg-accent-soft text-accent">{c.delivery === "email+text" ? "Email + text" : c.delivery === "email" ? "Email" : "Text"}</span>}
                {c.deliveryNote && <span className="ml-1 text-warn" title="A way this account chose to get statements that won't work">({c.deliveryNote})</span>}
              </td>
            </tr>
          ))}
          {!eligible.length && (
            <tr><td colSpan={9} className="py-6 text-center text-muted">No accounts match. {candidates.length} account{candidates.length === 1 ? " has" : "s have"} a balance.</td></tr>
          )}
        </tbody>
      </table>
    </section>
  );
}
