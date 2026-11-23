import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { BillingTabs } from "@/components/billing-tabs";
import { NoAccess } from "@/components/no-access";
import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";
import { getContext } from "@/lib/session";
import { recentStatementBatches, statementCandidates } from "@/server/billing";
import { StatementRun } from "./statement-run";

export const metadata: Metadata = { title: "Statements" };

export default function StatementsPage() {
  return (
    <div className="flex flex-col">
      <BillingTabs active="statements" />
      <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
        <Statements />
      </Suspense>
    </div>
  );
}

async function Statements() {
  const ctx = await getContext();
  if (!ctx.can("ledger.post")) return <NoAccess role={ctx.user.role} what="statements" />;
  const [candidates, batches] = await Promise.all([statementCandidates(ctx), recentStatementBatches(ctx)]);
  return (
    <div className="flex flex-col gap-4 p-6">
      <StatementRun
        today={ctx.today}
        candidates={candidates}
        defaultMessage={ctx.practice.statementMessage ?? ""}
        dueDays={ctx.practice.statementDueDays}
      />
      <section className="card overflow-hidden">
        <h2 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Recent statement runs</h2>
        <table className="table">
          <thead><tr><th>Date</th><th className="text-right">Statements</th><th>Emailed</th><th className="text-right">Total due</th><th>By</th><th /></tr></thead>
          <tbody>
            {batches.map((b) => (
              <tr key={b.batch ?? b.firstId}>
                <td>{formatDate(b.statementDate)}</td>
                <td className="text-right tabular-nums">{b.count}</td>
                <td className="text-xs text-muted">{b.emailed ? `${b.emailed} · ${b.viewed} opened` : "—"}</td>
                <td className="text-right tabular-nums">{money(b.totalDue)}</td>
                <td className="text-xs text-muted">{b.by ?? "—"}</td>
                <td className="text-right">
                  <Link className="text-xs underline" href={b.batch ? `/billing/statements/print?batch=${b.batch}` : `/billing/statements/print?id=${b.firstId}`}>Reprint</Link>
                </td>
              </tr>
            ))}
            {!batches.length && <tr><td colSpan={6}className="py-6 text-center text-muted">No statements sent yet.</td></tr>}
          </tbody>
        </table>
      </section>
    </div>
  );
}
