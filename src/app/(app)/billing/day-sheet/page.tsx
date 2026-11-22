import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { BillingTabs } from "@/components/billing-tabs";
import { NoAccess } from "@/components/no-access";
import { PrintButton } from "@/components/print-button";
import { formatDate, isISODate } from "@/lib/dates";
import { money } from "@/lib/money";
import { getContext } from "@/lib/session";
import { daySheet } from "@/server/billing";
import { CloseDay } from "./close-day";

export const metadata: Metadata = { title: "Day sheet" };

type Props = PageProps<"/billing/day-sheet">;

export default function DaySheetPage({ searchParams }: Props) {
  return (
    <div className="flex flex-col">
      <BillingTabs active="day-sheet" />
      <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
        <DaySheet searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

const KIND_LABEL: Record<string, string> = {
  charge: "Charge",
  payment: "Pt payment",
  insurance_payment: "Ins payment",
  adjustment: "Adjustment",
  refund: "Refund",
};

async function DaySheet({ searchParams }: Pick<Props, "searchParams">) {
  const sp = await searchParams;
  const ctx = await getContext();
  if (!ctx.can("ledger.post") && !ctx.can("reports.view")) return <NoAccess role={ctx.user.role} what="the day sheet" />;
  const to = isISODate(sp.to) ? sp.to : isISODate(sp.date) ? sp.date : ctx.today;
  const from = isISODate(sp.from) ? sp.from : to;
  const d = await daySheet(ctx, from, to);
  const closed = ctx.practice.closedThrough;
  const single = from === to;
  const t = d.totals;
  const receivedTotal = d.received.reduce((a, r) => a + r.total, 0);
  const methods = ["cash", "check", "card", "eft", "other"];
  const rec = (source: string, method: string) => d.received.find((r) => r.source === source && r.method === method);

  return (
    <div className="flex flex-col gap-4 p-6 print:p-0">
      <div className="flex flex-wrap items-end gap-2 print:hidden">
        <form className="flex items-end gap-2" action="/billing/day-sheet">
          <div>
            <label className="label" htmlFor="from">From</label>
            <input id="from" name="from" type="date" className="input" defaultValue={from} />
          </div>
          <div>
            <label className="label" htmlFor="to">To</label>
            <input id="to" name="to" type="date" className="input" defaultValue={to} />
          </div>
          <button className="btn">Run</button>
        </form>
        <Link className="btn btn-sm mb-0.5" href={`/billing/day-sheet?date=${ctx.today}`}>Today</Link>
        <div className="ml-auto flex items-center gap-2">
          <span className="text-xs text-muted">{closed ? `Books closed through ${formatDate(closed)}` : "No days closed yet"}</span>
          {ctx.can("ledger.close") && single && (!closed || to > closed) && to <= ctx.today && <CloseDay date={to} />}
          <PrintButton />
        </div>
      </div>

      <h2 className="hidden text-[15px] font-semibold print:block">
        {ctx.practice.name} — day sheet {single ? formatDate(from) : `${formatDate(from)} – ${formatDate(to)}`}
      </h2>

      {/* the proof: opening A/R + today's activity = closing A/R */}
      <section className="card overflow-hidden">
        <h3 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">
          Summary {single ? `for ${formatDate(from)}` : `${formatDate(from)} – ${formatDate(to)}`}
          {closed && to <= closed && <span className="chip ml-2 bg-bg text-muted">Closed</span>}
        </h3>
        <div className="grid grid-cols-1 gap-x-8 md:grid-cols-2">
          <table className="table">
            <tbody>
              <tr><td>Opening A/R</td><td className="text-right tabular-nums">{money(d.openingCents)}</td></tr>
              <tr><td>+ Charges (production)</td><td className="text-right tabular-nums">{money(t.charges)}</td></tr>
              <tr><td>− Patient payments</td><td className="text-right tabular-nums">{money(-t.patientPayments)}</td></tr>
              <tr><td>− Insurance payments</td><td className="text-right tabular-nums">{money(-t.insurancePayments)}</td></tr>
              <tr><td>− Credit adjustments</td><td className="text-right tabular-nums">{money(-t.creditAdjustments)}</td></tr>
              <tr><td>+ Debit adjustments</td><td className="text-right tabular-nums">{money(t.debitAdjustments)}</td></tr>
              <tr><td>+ Refunds</td><td className="text-right tabular-nums">{money(t.refunds)}</td></tr>
              <tr className="font-semibold"><td>Closing A/R</td><td className="text-right tabular-nums">{money(d.closingCents)}</td></tr>
            </tbody>
          </table>
          <table className="table">
            <thead>
              <tr><th>Money received</th><th className="text-right">Patient</th><th className="text-right">Insurance</th></tr>
            </thead>
            <tbody>
              {methods.map((m) => {
                const p = rec("patient", m);
                const i = rec("insurance", m);
                if (!p && !i) return null;
                return (
                  <tr key={m}>
                    <td className="capitalize">{m}</td>
                    <td className="text-right tabular-nums">{p ? `${money(p.total)} (${p.count})` : ""}</td>
                    <td className="text-right tabular-nums">{i ? `${money(i.total)} (${i.count})` : ""}</td>
                  </tr>
                );
              })}
              {!d.received.length && <tr><td colSpan={3} className="py-4 text-center text-muted">No payments received.</td></tr>}
              <tr className="font-semibold"><td>Total received</td><td colSpan={2} className="text-right tabular-nums">{money(receivedTotal)}</td></tr>
            </tbody>
          </table>
        </div>
        <p className="border-t border-line px-4 py-2 text-[11px] text-muted">
          Money received counts payments by the date they came in, voided ones excluded. Ledger totals include voids and reversals posted in this range, so they can differ.
        </p>
      </section>

      <section className="card overflow-hidden">
        <h3 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Production by provider</h3>
        <table className="table">
          <thead><tr><th>Provider</th><th className="text-right">Procedures</th><th className="text-right">Production</th></tr></thead>
          <tbody>
            {d.byProvider.map((r) => (
              <tr key={r.provider}><td>{r.provider}</td><td className="text-right tabular-nums">{r.procedures}</td><td className="text-right tabular-nums">{money(r.cents)}</td></tr>
            ))}
            {!d.byProvider.length && <tr><td colSpan={3} className="py-4 text-center text-muted">No procedures completed.</td></tr>}
          </tbody>
        </table>
      </section>

      <section className="card overflow-hidden">
        <h3 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Transactions ({d.entries.length})</h3>
        <table className="table">
          <thead>
            <tr>
              {!single && <th>Date</th>}
              <th>Patient</th>
              <th>Type</th>
              <th>Description</th>
              <th>Prov</th>
              <th>Entered by</th>
              <th className="text-right">Charges</th>
              <th className="text-right">Credits</th>
            </tr>
          </thead>
          <tbody>
            {d.entries.map((e) => (
              <tr key={e.id} className={e.reversesId ? "text-muted" : ""}>
                {!single && <td className="whitespace-nowrap">{formatDate(e.postedOn)}</td>}
                <td><Link className="hover:underline" href={`/patients/${e.patientId}?tab=ledger`}>{e.patient}</Link></td>
                <td className="text-xs">{KIND_LABEL[e.kind]}</td>
                <td>
                  {e.description}
                  {e.method && <span className="ml-1 text-xs text-muted">({e.method}{e.reference ? ` ${e.reference}` : ""})</span>}
                </td>
                <td className="text-xs">{e.provider ?? ""}</td>
                <td className="text-xs text-muted">{e.by ?? "—"}</td>
                <td className="text-right tabular-nums">{e.amountCents > 0 ? money(e.amountCents) : ""}</td>
                <td className="text-right tabular-nums">{e.amountCents < 0 ? money(-e.amountCents) : ""}</td>
              </tr>
            ))}
            {!d.entries.length && <tr><td colSpan={8} className="py-6 text-center text-muted">Nothing posted.</td></tr>}
          </tbody>
        </table>
      </section>
    </div>
  );
}
