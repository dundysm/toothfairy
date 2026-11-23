import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { getContext } from "@/lib/session";
import { addDays, formatDate, isISODate } from "@/lib/dates";
import { money } from "@/lib/money";
import { ledgerTotalsByKind, practiceAging, productionByProvider } from "@/server/queries";
import { NoAccess } from "@/components/no-access";

export const metadata: Metadata = { title: "Reports" };

export default function ReportsPage({ searchParams }: PageProps<"/reports">) {
  return (
    <div className="p-6">
      <div className="mb-4 flex items-baseline gap-4">
        <h1 className="text-[17px] font-semibold tracking-tight">Reports</h1>
        <Link className="text-[12.5px] text-muted hover:text-ink hover:underline" href="/referrals/sources">Referral sources</Link>
        <Link className="text-[12.5px] text-muted hover:text-ink hover:underline" href="/prescriptions">Prescription log</Link>
      </div>
      <Suspense fallback={<div className="text-muted">Loading…</div>}>
        <Reports searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Reports({ searchParams }: { searchParams: PageProps<"/reports">["searchParams"] }) {
  const sp = await searchParams;
  const ctx = await getContext();
  if (!ctx.can("reports.view")) return <NoAccess role={ctx.user.role} what="reports" />;
  const to = isISODate(sp.to) ? sp.to : ctx.today;
  const from = isISODate(sp.from) ? sp.from : addDays(to, -29);

  const prod = await productionByProvider(ctx, from, to);
  const ledger = await ledgerTotalsByKind(ctx, from, to);
  const aging = await practiceAging(ctx);

  const production = prod.reduce((a, r) => a + r.productionCents, 0);
  const sum = (pred: (r: (typeof ledger)[number]) => boolean) => ledger.filter(pred).reduce((a, r) => a + r.totalCents, 0);
  const patientPay = -sum((r) => r.kind === "payment");
  const insurancePay = -sum((r) => r.kind === "insurance_payment");
  const adjustments = sum((r) => r.kind === "adjustment");
  const collections = patientPay + insurancePay;
  const byMethod = new Map<string, number>();
  for (const r of ledger) if (r.kind !== "adjustment") byMethod.set(r.method ?? "other", (byMethod.get(r.method ?? "other") ?? 0) - r.totalCents);

  return (
    <div className="flex flex-col gap-4">
      <form className="flex items-end gap-2" action="/reports">
        <div>
          <label className="label" htmlFor="from">From</label>
          <input id="from" name="from" type="date" className="input" defaultValue={from} />
        </div>
        <div>
          <label className="label" htmlFor="to">To</label>
          <input id="to" name="to" type="date" className="input" defaultValue={to} />
        </div>
        <button className="btn">Run</button>
        <span className="ml-2 pb-2 text-xs text-muted">{formatDate(from)} – {formatDate(to)}</span>
      </form>

      <div className="grid grid-cols-4 gap-3">
        <Stat label="Gross production" value={money(production)} />
        <Stat label="Collections" value={money(collections)} sub={production ? `${Math.round((collections / production) * 100)}% of production` : undefined} />
        <Stat label="Adjustments" value={money(adjustments)} />
        <Stat label="Total A/R" value={money(aging.balance)} sub={`${aging.accounts} accounts with a balance`} />
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="card overflow-hidden">
          <h2 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Production by provider</h2>
          <table className="table">
            <thead><tr><th>Provider</th><th className="text-right">Procedures</th><th className="text-right">Production</th></tr></thead>
            <tbody>
              {prod.map((r) => (
                <tr key={r.providerId}>
                  <td>{r.provider} <span className="text-xs text-muted">{r.abbr}</span></td>
                  <td className="text-right tabular-nums">{r.procedures}</td>
                  <td className="text-right tabular-nums">{money(r.productionCents)}</td>
                </tr>
              ))}
              {!prod.length && <tr><td colSpan={3} className="py-6 text-center text-muted">No completed procedures in range.</td></tr>}
            </tbody>
          </table>
        </div>

        <div className="card overflow-hidden">
          <h2 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Collections</h2>
          <table className="table">
            <tbody>
              <tr><td>Patient payments</td><td className="text-right tabular-nums">{money(patientPay)}</td></tr>
              <tr><td>Insurance payments</td><td className="text-right tabular-nums">{money(insurancePay)}</td></tr>
              {[...byMethod.entries()].map(([m, v]) => (
                <tr key={m} className="text-muted"><td className="pl-6 capitalize">{m}</td><td className="text-right tabular-nums">{money(v)}</td></tr>
              ))}
              <tr className="font-semibold"><td>Total</td><td className="text-right tabular-nums">{money(collections)}</td></tr>
            </tbody>
          </table>
        </div>
      </div>

      <div className="card overflow-hidden">
        <h2 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Accounts receivable aging (all accounts, as of {formatDate(ctx.today)})</h2>
        <table className="table">
          <thead><tr><th className="text-right">0–30</th><th className="text-right">31–60</th><th className="text-right">61–90</th><th className="text-right">90+</th><th className="text-right">Credits</th><th className="text-right">Balance</th></tr></thead>
          <tbody>
            <tr className="tabular-nums">
              <td className="text-right">{money(aging.current)}</td>
              <td className="text-right">{money(aging.d31_60)}</td>
              <td className="text-right">{money(aging.d61_90)}</td>
              <td className="text-right text-danger">{money(aging.over90)}</td>
              <td className="text-right">{money(-aging.credit)}</td>
              <td className="text-right font-semibold">{money(aging.balance)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="card px-4 py-3">
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-0.5 text-[20px] font-semibold tabular-nums tracking-tight">{value}</div>
      {sub && <div className="text-[11px] text-muted">{sub}</div>}
    </div>
  );
}
