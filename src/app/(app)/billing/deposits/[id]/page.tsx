import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { Letterhead } from "@/components/letterhead";
import { NoAccess } from "@/components/no-access";
import { PrintButton } from "@/components/print-button";
import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";
import { audit, getContext } from "@/lib/session";
import { getDeposit } from "@/server/billing";

export const metadata: Metadata = { title: "Deposit slip" };
type Props = PageProps<"/billing/deposits/[id]">;

export default function DepositSlipPage({ params }: Props) {
  return (
    <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
      <Slip params={params} />
    </Suspense>
  );
}

async function Slip({ params }: Pick<Props, "params">) {
  const { id } = await params;
  const ctx = await getContext();
  if (!ctx.can("ledger.post")) return <NoAccess role={ctx.user.role} what="deposits" />;
  const d = await getDeposit(ctx, Number(id));
  if (!d) notFound();
  await audit(ctx, "view", "deposit", d.deposit.id);

  const checks = d.items.filter((i) => i.method === "check");
  const cash = d.items.filter((i) => i.method === "cash");
  const other = d.items.filter((i) => i.method !== "check" && i.method !== "cash");
  const sum = (xs: typeof d.items) => xs.reduce((a, i) => a + i.amountCents, 0);
  const payer = (i: (typeof d.items)[number]) => (i.source === "insurance" && i.carrier ? i.carrier : `${i.payerLast}, ${i.payerFirst}`);
  const voided = d.items.filter((i) => i.voidedAt);

  return (
    <div className="mx-auto max-w-3xl p-6 print:max-w-none print:p-0">
      <div className="mb-4 flex items-center print:hidden">
        <Link href="/billing/deposits" className="text-xs text-muted hover:underline">← Deposits</Link>
        <div className="ml-auto"><PrintButton /></div>
      </div>
      <article className="card flex flex-col gap-4 p-6 print:border-0 print:p-0">
        <Letterhead
          practice={ctx.practice}
          right={
            <>
              <div className="text-[15px] font-semibold">Deposit #{d.deposit.id}</div>
              <div>{formatDate(d.deposit.depositedOn)}</div>
              {d.by && <div className="text-muted">Prepared by {d.by}</div>}
            </>
          }
        />
        {voided.length > 0 && (
          <p className="rounded-md border border-warn/40 px-3 py-2 text-[12px] text-warn">
            {voided.length} item{voided.length === 1 ? " was" : "s were"} voided after this deposit was made (returned check or correction). The bank deposit itself is unchanged; the reversal is on the ledger.
          </p>
        )}

        <section>
          <h2 className="mb-1 text-[13px] font-semibold">Checks ({checks.length})</h2>
          <table className="table">
            <thead><tr><th>Check #</th><th>Payer</th><th>Received</th><th className="text-right">Amount</th></tr></thead>
            <tbody>
              {checks.map((i) => (
                <tr key={i.id}>
                  <td className="font-mono">{i.reference ?? "—"}</td>
                  <td>{payer(i)}</td>
                  <td>{formatDate(i.receivedOn)}</td>
                  <td className="text-right tabular-nums">{money(i.amountCents)}</td>
                </tr>
              ))}
              {!checks.length && <tr><td colSpan={4} className="text-muted">None</td></tr>}
              <tr className="font-semibold"><td colSpan={3}>Total checks</td><td className="text-right tabular-nums">{money(sum(checks))}</td></tr>
            </tbody>
          </table>
        </section>

        <section>
          <table className="table">
            <tbody>
              <tr className="font-semibold"><td>Cash ({cash.length} payment{cash.length === 1 ? "" : "s"})</td><td className="text-right tabular-nums">{money(sum(cash))}</td></tr>
              {other.length > 0 && (
                <tr><td>Card / EFT / other ({other.length}) — settled electronically, listed for reconciliation</td><td className="text-right tabular-nums">{money(sum(other))}</td></tr>
              )}
            </tbody>
          </table>
        </section>

        <div className="flex items-center justify-between border-t-2 border-ink pt-2 text-[15px] font-semibold">
          <span>Deposit total ({d.deposit.itemCount} items)</span>
          <span className="tabular-nums">{money(d.deposit.totalCents)}</span>
        </div>
        {d.deposit.note && <p className="text-[12px] text-muted">Note: {d.deposit.note}</p>}
      </article>
    </div>
  );
}
