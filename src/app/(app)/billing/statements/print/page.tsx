import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { Letterhead, addressLines } from "@/components/letterhead";
import { NoAccess } from "@/components/no-access";
import { PrintButton } from "@/components/print-button";
import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";
import { audit, getContext } from "@/lib/session";
import { getStatements } from "@/server/billing";

/*
 * Patient statements, one per page. Sized for US letter and a #10 double-window
 * envelope: practice return address top-left, guarantor address below it, and
 * a tear-off remittance stub at the bottom.
 */

export const metadata: Metadata = { title: "Statements (print)" };
type Props = PageProps<"/billing/statements/print">;

export default function PrintStatementsPage({ searchParams }: Props) {
  return (
    <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
      <PrintStatements searchParams={searchParams} />
    </Suspense>
  );
}

async function PrintStatements({ searchParams }: Pick<Props, "searchParams">) {
  const sp = await searchParams;
  const ctx = await getContext();
  if (!ctx.can("ledger.view")) return <NoAccess role={ctx.user.role} what="statements" />;
  const id = Number(sp.id);
  const batch = typeof sp.batch === "string" ? sp.batch : null;
  if (!batch && !(Number.isInteger(id) && id > 0)) notFound();
  const rows = await getStatements(ctx, batch ? { batch } : { id });
  if (!rows.length) notFound();
  await audit(ctx, "print", "statements", rows.length === 1 ? rows[0].statement.id : null, { count: rows.length, batch });

  return (
    <div className="mx-auto max-w-[8.5in] p-6 print:max-w-none print:p-0">
      <div className="mb-4 flex items-center gap-3 print:hidden">
        <Link href="/billing/statements" className="text-xs text-muted hover:underline">← Statements</Link>
        <span className="text-xs text-muted">{rows.length} statement{rows.length === 1 ? "" : "s"}</span>
        <div className="ml-auto"><PrintButton /></div>
      </div>
      <div className="flex flex-col gap-6 print:gap-0">
        {rows.map(({ statement: st, guarantor: g }) => (
          <article key={st.id} className="card flex flex-col gap-4 p-8 print:min-h-[10in] print:break-after-page print:rounded-none print:border-0 print:p-0">
            <Letterhead
              practice={ctx.practice}
              right={
                <>
                  <div className="text-[15px] font-semibold">Statement</div>
                  <div>Date: {formatDate(st.statementDate)}</div>
                  <div>Account: {g.chartNo}</div>
                </>
              }
            />
            <div className="mt-2 text-[13px] leading-snug">
              <div className="font-medium">{g.firstName} {g.lastName}</div>
              {addressLines(g).map((l) => <div key={l}>{l}</div>)}
            </div>

            <table className="table text-[12px]">
              <thead>
                <tr><th>Date</th><th>Patient</th><th>Description</th><th className="text-right">Charges</th><th className="text-right">Credits</th></tr>
              </thead>
              <tbody>
                <tr>
                  <td>{formatDate(st.periodStart)}</td>
                  <td />
                  <td className="font-medium">Previous balance</td>
                  <td className="text-right font-medium tabular-nums">{st.previousBalanceCents >= 0 ? money(st.previousBalanceCents) : ""}</td>
                  <td className="text-right font-medium tabular-nums">{st.previousBalanceCents < 0 ? money(-st.previousBalanceCents) : ""}</td>
                </tr>
                {st.lines.map((l, i) => (
                  <tr key={i}>
                    <td className="whitespace-nowrap">{formatDate(l.postedOn)}</td>
                    <td>{l.patient}</td>
                    <td>{l.description}</td>
                    <td className="text-right tabular-nums">{l.amountCents > 0 ? money(l.amountCents) : ""}</td>
                    <td className="text-right tabular-nums">{l.amountCents < 0 ? money(-l.amountCents) : ""}</td>
                  </tr>
                ))}
                {!st.lines.length && <tr><td colSpan={5} className="text-muted">No new activity since the last statement.</td></tr>}
              </tbody>
            </table>

            <div className="grid grid-cols-[1fr_auto] gap-6">
              <table className="table text-[12px]">
                <thead><tr><th className="text-right">Current</th><th className="text-right">31–60</th><th className="text-right">61–90</th><th className="text-right">Over 90</th></tr></thead>
                <tbody>
                  <tr className="tabular-nums">
                    <td className="text-right">{money(st.aging.current)}</td>
                    <td className="text-right">{money(st.aging.d31_60)}</td>
                    <td className="text-right">{money(st.aging.d61_90)}</td>
                    <td className="text-right">{money(st.aging.over90)}</td>
                  </tr>
                </tbody>
              </table>
              <dl className="grid min-w-56 grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-[13px]">
                <dt>Account balance</dt><dd className="text-right tabular-nums">{money(st.balanceCents)}</dd>
                <dt>Est. insurance pending</dt><dd className="text-right tabular-nums">{st.pendingInsuranceCents ? `−${money(st.pendingInsuranceCents)}` : money(0)}</dd>
                <dt className="border-t border-ink pt-1 font-semibold">Amount due</dt><dd className="border-t border-ink pt-1 text-right font-semibold tabular-nums">{money(st.amountDueCents)}</dd>
                <dt>Please pay by</dt><dd className="text-right">{formatDate(st.dueDate)}</dd>
              </dl>
            </div>
            {st.pendingInsuranceCents > 0 && (
              <p className="text-[11px] text-muted">Insurance amounts are estimates. If your plan pays less than estimated, the difference will appear on a later statement.</p>
            )}
            {st.message && <p className="rounded-md bg-bg px-3 py-2 text-[12px] print:border print:border-line print:bg-transparent">{st.message}</p>}

            {/* remittance stub */}
            <div className="mt-auto border-t-2 border-dashed border-line pt-4 text-[12px]">
              <div className="mb-2 text-[10px] text-muted uppercase">Detach and return with your payment</div>
              <div className="grid grid-cols-2 gap-6">
                <div>
                  <div className="font-medium">{g.firstName} {g.lastName}</div>
                  <div>Account {g.chartNo} · Statement {formatDate(st.statementDate)}</div>
                  <div className="mt-3 font-medium">Make checks payable to</div>
                  <div>{ctx.practice.billingName || ctx.practice.name}</div>
                  {addressLines(ctx.practice).map((l) => <div key={l}>{l}</div>)}
                </div>
                <dl className="grid grid-cols-[auto_1fr] items-end gap-x-3 gap-y-2.5">
                  <dt>Amount due</dt><dd className="font-semibold tabular-nums">{money(st.amountDueCents)}</dd>
                  <dt>Amount enclosed</dt><dd className="border-b border-ink">&nbsp;</dd>
                  <dt>Card number</dt><dd className="border-b border-ink">&nbsp;</dd>
                  <dt>Exp. / signature</dt><dd className="border-b border-ink">&nbsp;</dd>
                </dl>
              </div>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
