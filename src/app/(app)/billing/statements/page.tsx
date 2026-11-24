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
import { recentOnlinePayments } from "@/db/online-payments";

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
  const [candidates, batches, online] = await Promise.all([statementCandidates(ctx), recentStatementBatches(ctx), recentOnlinePayments(ctx.db, ctx.practiceId)]);
  return (
    <div className="flex flex-col gap-4 p-6">
      <StatementRun
        today={ctx.today}
        candidates={candidates}
        defaultMessage={ctx.practice.statementMessage ?? ""}
        dueDays={ctx.practice.statementDueDays}
      />
      {online.length > 0 && (
        <section className="card overflow-hidden">
          <h2 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Paid online</h2>
          <table className="table">
            <thead><tr><th>When</th><th>Account</th><th>Card</th><th className="text-right">Amount</th><th /></tr></thead>
            <tbody>
              {online.map(({ op, first, last }) => (
                <tr key={op.id}>
                  <td className="whitespace-nowrap text-[12px]">{op.paidAt!.toLocaleString("en-US", { timeZone: ctx.practice.timezone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</td>
                  <td><Link className="hover:underline" href={`/patients/${op.guarantorId}?tab=ledger`}>{first} {last}</Link></td>
                  <td className="text-xs text-muted">{op.cardBrand === "test" ? "Test checkout" : [op.cardBrand, op.cardLast4 && `…${op.cardLast4}`].filter(Boolean).join(" ") || "Card"}</td>
                  <td className="text-right tabular-nums">{money(op.amountCents)}</td>
                  <td className="text-right">{op.paymentId && <Link className="text-xs underline" href={`/billing/payments/${op.paymentId}`}>Receipt</Link>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      <section className="card overflow-hidden">
        <h2 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Recent statement runs</h2>
        <table className="table">
          <thead><tr><th>Date</th><th className="text-right">Statements</th><th>Sent</th><th className="text-right">Total due</th><th>By</th><th /></tr></thead>
          <tbody>
            {batches.map((b) => (
              <tr key={b.batch ?? b.firstId}>
                <td>{formatDate(b.statementDate)}</td>
                <td className="text-right tabular-nums">{b.count}</td>
                <td className="text-xs text-muted">{b.sent ? `${b.sent} · ${b.viewed} opened${b.paid ? ` · ${b.paid} paid online` : ""}` : "—"}</td>
                <td className="text-right tabular-nums">{money(b.totalDue)}</td>
                <td className="text-xs text-muted">{b.by ?? "—"}</td>
                <td className="text-right">
                  <Link className="text-xs underline" href={b.batch ? `/billing/statements/print?batch=${b.batch}` : `/billing/statements/print?id=${b.firstId}`}>Reprint</Link>
                </td>
              </tr>
            ))}
            {!batches.length && <tr><td colSpan={6} className="py-6 text-center text-muted">No statements sent yet.</td></tr>}
          </tbody>
        </table>
      </section>
    </div>
  );
}
