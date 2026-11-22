import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { BillingTabs } from "@/components/billing-tabs";
import { NoAccess } from "@/components/no-access";
import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";
import { getContext } from "@/lib/session";
import { listDeposits, undepositedPayments } from "@/server/billing";
import { DepositBuilder } from "./deposit-builder";

export const metadata: Metadata = { title: "Deposits" };

export default function DepositsPage() {
  return (
    <div className="flex flex-col">
      <BillingTabs active="deposits" />
      <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
        <Deposits />
      </Suspense>
    </div>
  );
}

async function Deposits() {
  const ctx = await getContext();
  if (!ctx.can("ledger.post")) return <NoAccess role={ctx.user.role} what="deposits" />;
  const [pending, history] = await Promise.all([undepositedPayments(ctx), listDeposits(ctx)]);
  return (
    <div className="flex flex-col gap-4 p-6">
      <DepositBuilder
        today={ctx.today}
        payments={pending.map((p) => ({
          id: p.id,
          source: p.source,
          method: p.method,
          reference: p.reference,
          amountCents: p.amountCents,
          receivedOn: p.receivedOn,
          payer: p.source === "insurance" && p.carrier ? `${p.carrier} (account of ${p.payerFirst} ${p.payerLast})` : `${p.payerLast}, ${p.payerFirst}`,
        }))}
      />

      <section className="card overflow-hidden">
        <h2 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Past deposits</h2>
        <table className="table">
          <thead><tr><th>#</th><th>Date</th><th className="text-right">Items</th><th className="text-right">Total</th><th>By</th><th>Note</th><th /></tr></thead>
          <tbody>
            {history.map(({ deposit: d, by }) => (
              <tr key={d.id}>
                <td>{d.id}</td>
                <td>{formatDate(d.depositedOn)}</td>
                <td className="text-right tabular-nums">{d.itemCount}</td>
                <td className="text-right tabular-nums">{money(d.totalCents)}</td>
                <td className="text-xs text-muted">{by ?? "—"}</td>
                <td className="text-xs">{d.note}</td>
                <td className="text-right"><Link className="text-xs underline" href={`/billing/deposits/${d.id}`}>Slip</Link></td>
              </tr>
            ))}
            {!history.length && <tr><td colSpan={7} className="py-6 text-center text-muted">No deposits yet.</td></tr>}
          </tbody>
        </table>
      </section>
    </div>
  );
}
