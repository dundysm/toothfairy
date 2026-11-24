import { Suspense } from "react";
import type { Metadata } from "next";
import { BillingTabs } from "@/components/billing-tabs";
import { NoAccess } from "@/components/no-access";
import { financePreview, listFinanceRuns } from "@/db/finance-charges";
import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";
import { getContext } from "@/lib/session";
import { FinanceRun } from "./finance-run";
import { FinanceSettings } from "./finance-settings";

export const metadata: Metadata = { title: "Finance charges" };

export default function FinanceChargesPage() {
  return (
    <div className="flex flex-col">
      <BillingTabs active="finance" />
      <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
        <Finance />
      </Suspense>
    </div>
  );
}

async function Finance() {
  const ctx = await getContext();
  if (!ctx.can("ledger.view")) return <NoAccess role={ctx.user.role} what="finance charges" />;
  const p = ctx.practice;
  const [rows, runs] = await Promise.all([p.financeChargesEnabled ? financePreview(ctx.db, p, ctx.today) : Promise.resolve([]), listFinanceRuns(ctx.db, ctx.practiceId)]);
  return (
    <div className="grid grid-cols-1 gap-4 p-6 xl:grid-cols-[1fr_340px]">
      <div className="flex flex-col gap-4">
        {p.financeChargesEnabled ? (
          <FinanceRun rows={rows} aprBps={p.financeAprBps} afterDays={p.financeAfterDays} today={ctx.today} canRun={ctx.can("ledger.close")} closed={!!p.closedThrough && ctx.today <= p.closedThrough} />
        ) : (
          <section className="card p-6 text-[13px]">
            <h2 className="text-[14px] font-semibold">Finance charges are off</h2>
            <p className="mt-1 text-muted">
              When they&apos;re on, a monthly run adds interest to the part of each balance older than your cut-off. Accounts on a payment plan, at a collection agency, or marked &ldquo;no finance charges&rdquo; are skipped, and insurance still expected is never charged.
            </p>
            <p className="mt-2 text-muted">Patients must have agreed to finance charges beforehand (usually in your financial policy), and your state limits the rate.</p>
          </section>
        )}
        <section className="card overflow-hidden">
          <h2 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Past runs</h2>
          <table className="table">
            <thead><tr><th>Date</th><th>Rate</th><th>Older than</th><th className="text-right">Accounts</th><th className="text-right">Total</th><th>By</th></tr></thead>
            <tbody>
              {runs.map(({ run, by }) => (
                <tr key={run.id}>
                  <td>{formatDate(run.runOn)}</td>
                  <td>{(run.aprBps / 100).toFixed(2)}% a year</td>
                  <td>{run.afterDays} days</td>
                  <td className="text-right tabular-nums">{run.count}</td>
                  <td className="text-right tabular-nums">{money(run.totalCents)}</td>
                  <td className="text-xs text-muted">{by ?? ""}</td>
                </tr>
              ))}
              {!runs.length && <tr><td colSpan={6} className="py-6 text-center text-muted">No finance charges have been run.</td></tr>}
            </tbody>
          </table>
          <p className="border-t border-line px-4 py-2 text-[11px] text-muted">A finance charge posted by mistake can be reversed from the patient&apos;s ledger like any adjustment.</p>
        </section>
      </div>
      <FinanceSettings
        canEdit={ctx.can("practice.manage")}
        enabled={p.financeChargesEnabled}
        apr={(p.financeAprBps / 100).toString()}
        afterDays={p.financeAfterDays}
        minBalance={(p.financeMinBalanceCents / 100).toFixed(2)}
        minCharge={(p.financeMinChargeCents / 100).toFixed(2)}
      />
    </div>
  );
}
