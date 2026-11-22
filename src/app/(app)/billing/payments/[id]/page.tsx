import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { Letterhead } from "@/components/letterhead";
import { NoAccess } from "@/components/no-access";
import { PrintButton } from "@/components/print-button";
import { formatDate, localISODate } from "@/lib/dates";
import { money } from "@/lib/money";
import { audit, getContext } from "@/lib/session";
import { getPayment } from "@/server/billing";

export const metadata: Metadata = { title: "Receipt" };
type Props = PageProps<"/billing/payments/[id]">;

export default function ReceiptPage({ params }: Props) {
  return (
    <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
      <Receipt params={params} />
    </Suspense>
  );
}

const METHOD: Record<string, string> = { cash: "Cash", check: "Check", card: "Card", eft: "EFT", other: "Other" };

async function Receipt({ params }: Pick<Props, "params">) {
  const { id } = await params;
  const ctx = await getContext();
  if (!ctx.can("ledger.view")) return <NoAccess role={ctx.user.role} what="payments" />;
  const p = await getPayment(ctx, Number(id));
  if (!p) notFound();
  await audit(ctx, "view", "payment", p.payment.id);
  const pay = p.payment;
  const g = p.guarantor;

  return (
    <div className="mx-auto max-w-xl p-6 print:max-w-none print:p-0">
      <div className="mb-4 flex items-center print:hidden">
        <Link href={`/patients/${g.id}?tab=ledger`} className="text-xs text-muted hover:underline">← {g.firstName} {g.lastName}&apos;s ledger</Link>
        <div className="ml-auto"><PrintButton /></div>
      </div>
      <article className="card flex flex-col gap-4 p-6 print:border-0 print:p-0">
        <Letterhead
          practice={ctx.practice}
          right={
            <>
              <div className="text-[15px] font-semibold">{pay.voidedAt ? "VOIDED receipt" : "Receipt"}</div>
              <div>#{pay.id}</div>
              <div>{formatDate(pay.receivedOn)}</div>
            </>
          }
        />
        {pay.voidedAt && (
          <p className="rounded-md border border-danger/40 px-3 py-2 text-[12px] text-danger">
            Voided {formatDate(localISODate(pay.voidedAt, ctx.practice.timezone))}{pay.voidReason ? ` — ${pay.voidReason}` : ""}. This payment no longer counts toward the account.
          </p>
        )}
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
          <dt className="text-muted">Received from</dt>
          <dd>{pay.source === "insurance" && p.carrier ? p.carrier.name : `${g.firstName} ${g.lastName}`}</dd>
          <dt className="text-muted">Account</dt>
          <dd>{g.firstName} {g.lastName} · {g.chartNo}</dd>
          <dt className="text-muted">Method</dt>
          <dd>{METHOD[pay.method] ?? pay.method}{pay.reference ? ` · ${pay.method === "check" ? "check #" : ""}${pay.reference}` : ""}</dd>
          {p.createdBy && (<><dt className="text-muted">Taken by</dt><dd>{p.createdBy}</dd></>)}
        </dl>
        <table className="table text-[13px]">
          <thead><tr><th>Applied to</th><th className="text-right">Amount</th></tr></thead>
          <tbody>
            {p.allocations.map((a) => (
              <tr key={a.id}><td>{a.first} {a.last}</td><td className="text-right tabular-nums">{money(-a.amountCents)}</td></tr>
            ))}
            <tr className="font-semibold"><td>Total paid</td><td className="text-right tabular-nums">{money(pay.amountCents)}</td></tr>
          </tbody>
        </table>
        <div className="flex justify-between border-t border-line pt-2 text-[13px]">
          <span>Account balance now</span>
          <span className="font-semibold tabular-nums">{p.familyBalanceCents < 0 ? `${money(-p.familyBalanceCents)} credit` : money(p.familyBalanceCents)}</span>
        </div>
        <p className="text-center text-[12px] text-muted">Thank you!</p>
      </article>
    </div>
  );
}
