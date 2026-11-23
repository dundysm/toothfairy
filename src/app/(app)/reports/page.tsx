import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { getContext } from "@/lib/session";
import { addDays, formatDate, isISODate } from "@/lib/dates";
import { money } from "@/lib/money";
import { ledgerTotalsByKind, practiceAging, productionByProvider } from "@/server/queries";
import { NoAccess } from "@/components/no-access";
import { scheduledVsActual } from "@/db/production";
import { goalPercent } from "@/lib/production";
import { plansPresented } from "@/db/followup";
import { acceptance } from "@/lib/treatment-followup";
import { reappointmentReport } from "@/db/reappointment";
import { REAPPOINT_TARGET_PCT, reappointStats } from "@/lib/reappointment";
import { CsvButton } from "@/components/csv-button";
import { dollars } from "@/lib/report-builder";

export const metadata: Metadata = { title: "Reports" };

export default function ReportsPage({ searchParams }: PageProps<"/reports">) {
  return (
    <div className="p-6">
      <div className="mb-4 flex items-baseline gap-4">
        <h1 className="text-[17px] font-semibold tracking-tight">Reports</h1>
        <Link className="text-[12.5px] font-medium text-accent hover:underline" href="/reports/custom">Custom reports &amp; CSV export</Link>
        <Link className="text-[12.5px] text-muted hover:text-ink hover:underline" href="/reports/hygiene">Hygiene reappointment</Link>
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
  const cases = acceptance(await plansPresented(ctx.db, ctx.practiceId, from, to));
  const hyg = await reappointmentReport(ctx.db, ctx.practiceId, from, to, ctx.today);
  const reappt = reappointStats(hyg.visits);
  const sva = await scheduledVsActual(ctx.db, ctx.practiceId, from, to, ctx.today);
  const svaTotal = sva.reduce((a, r) => ({ scheduled: a.scheduled + r.scheduledCents, actual: a.actual + r.actualCents, lost: a.lost + r.lostCents, goal: a.goal + (r.goalCents ?? 0), goalToDate: a.goalToDate + (r.goalToDateCents ?? 0) }), { scheduled: 0, actual: 0, lost: 0, goal: 0, goalToDate: 0 });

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
          <div className="flex items-baseline border-b border-line px-4 py-2.5">
            <h2 className="text-[13px] font-semibold">Production by provider</h2>
            <span className="ml-auto"><CsvButton name={`Production by provider ${from} to ${to}`} today={ctx.today} header={["Provider", "Abbreviation", "Procedures", "Production"]} rows={prod.map((r) => [r.provider, r.abbr, r.procedures, dollars(r.productionCents)])} /></span>
          </div>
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
          <div className="flex items-baseline border-b border-line px-4 py-2.5">
            <h2 className="text-[13px] font-semibold">Collections</h2>
            <span className="ml-auto">
              <CsvButton
                name={`Collections ${from} to ${to}`}
                today={ctx.today}
                header={["Line", "Amount"]}
                rows={[["Patient payments", dollars(patientPay)], ["Insurance payments", dollars(insurancePay)], ...[...byMethod.entries()].map(([m, v]) => [`  ${m}`, dollars(v)]), ["Total", dollars(collections)]]}
              />
            </span>
          </div>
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
        <div className="border-b border-line px-4 py-2.5">
          <div className="flex items-baseline">
            <h2 className="text-[13px] font-semibold">Scheduled vs. actual production</h2>
            <span className="ml-auto">
              <CsvButton
                name={`Scheduled vs actual ${from} to ${to}`}
                today={ctx.today}
                header={["Provider", "Abbreviation", "Days", "Goal", "Scheduled", "Of it estimated", "Actual", "Goal to date", "Actual vs goal to date %", "Lost to broken visits"]}
                rows={sva.map((r) => [r.name, r.abbr, r.days, dollars(r.goalCents), dollars(r.scheduledCents), dollars(r.estimatedCents), dollars(r.actualCents), dollars(r.goalToDateCents), goalPercent(r.actualCents, r.goalToDateCents), dollars(r.lostCents)])}
              />
            </span>
          </div>
          <p className="text-[11.5px] text-muted">
            Scheduled: fees of the procedures on visits in this range (recall visits with nothing attached at their recall type&apos;s typical value; cancelled visits left out).
            Actual: procedures completed in this range. Goal: each provider&apos;s daily goal times the days they work; actual is measured against the goal for days up to today. Set goals under Schedule → Hours &amp; time off.
          </p>
        </div>
        <table className="table">
          <thead>
            <tr>
              <th>Provider</th>
              <th className="text-right">Days</th>
              <th className="text-right">Goal</th>
              <th className="text-right">Scheduled</th>
              <th className="text-right">Actual</th>
              <th className="text-right">Actual vs. goal to date</th>
              <th className="text-right">Lost to broken visits</th>
            </tr>
          </thead>
          <tbody>
            {sva.map((r) => {
              const pct = goalPercent(r.actualCents, r.goalToDateCents);
              return (
                <tr key={r.providerId} className="tabular-nums">
                  <td>{r.name} <span className="text-xs text-muted">{r.abbr}</span></td>
                  <td className="text-right">{r.days}</td>
                  <td className="text-right">{r.goalCents != null ? money(r.goalCents) : <span className="text-muted">—</span>}</td>
                  <td className="text-right">
                    {money(r.scheduledCents)}
                    {r.estimatedCents > 0 && <div className="text-[11px] text-muted">{money(r.estimatedCents)} estimated</div>}
                  </td>
                  <td className="text-right">{money(r.actualCents)}</td>
                  <td className={`text-right ${pct == null ? "text-muted" : pct >= 100 ? "text-accent" : pct < 80 ? "text-warn" : ""}`}>{pct == null ? "—" : `${pct}%`}</td>
                  <td className={`text-right ${r.lostCents ? "text-danger" : "text-muted"}`}>{money(r.lostCents)}</td>
                </tr>
              );
            })}
            <tr className="font-semibold tabular-nums">
              <td>Total</td>
              <td />
              <td className="text-right">{svaTotal.goal ? money(svaTotal.goal) : "—"}</td>
              <td className="text-right">{money(svaTotal.scheduled)}</td>
              <td className="text-right">{money(svaTotal.actual)}</td>
              <td className="text-right">{svaTotal.goalToDate ? `${goalPercent(svaTotal.actual, svaTotal.goalToDate)}%` : "—"}</td>
              <td className="text-right">{money(svaTotal.lost)}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div className="card overflow-hidden">
        <div className="border-b border-line px-4 py-2.5">
          <div className="flex items-baseline">
            <h2 className="text-[13px] font-semibold">Case acceptance</h2>
            <span className="ml-auto">
              <CsvButton
                name={`Case acceptance ${from} to ${to}`}
                today={ctx.today}
                header={["", "Plans", "Amount"]}
                rows={[["Presented", cases.presented, dollars(cases.presentedCents)], ["Accepted", cases.accepted, dollars(cases.acceptedCents)], ["Declined", cases.rejected, dollars(cases.rejectedCents)], ["Not decided yet", cases.open, dollars(cases.openCents)]]}
              />
            </span>
          </div>
          <p className="text-[11.5px] text-muted">Treatment plans created in this range, by what the patient decided. Follow up undecided plans from Recall &amp; lists → Treatment follow-up.</p>
        </div>
        <table className="table">
          <thead><tr><th /><th className="text-right">Plans</th><th className="text-right">Amount</th><th className="text-right">Share of amount</th></tr></thead>
          <tbody className="tabular-nums">
            {([["Presented", cases.presented, cases.presentedCents], ["Accepted", cases.accepted, cases.acceptedCents], ["Declined", cases.rejected, cases.rejectedCents], ["Not decided yet", cases.open, cases.openCents]] as const).map(([label, n, cents], i) => (
              <tr key={label} className={i === 0 ? "font-semibold" : ""}>
                <td>{label}</td>
                <td className="text-right">{n}</td>
                <td className="text-right">{money(cents)}</td>
                <td className="text-right text-muted">{i === 0 || !cases.presentedCents ? "" : `${Math.round((cents / cases.presentedCents) * 100)}%`}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {cases.presented > 0 && <p className="px-4 py-2 text-[12px] text-muted">Acceptance: {cases.ratePct}% of plans, {cases.dollarRatePct}% of dollars.</p>}
      </div>

      <div className="card overflow-hidden">
        <div className="flex items-baseline gap-3 border-b border-line px-4 py-2.5">
          <h2 className="text-[13px] font-semibold">Hygiene reappointment</h2>
          <p className="text-[11.5px] text-muted">Hygiene visits in this range where the patient left with the next one booked. Target {REAPPOINT_TARGET_PCT}%.</p>
          <Link className="ml-auto text-[12px] text-accent hover:underline" href={`/reports/hygiene?from=${from}&to=${to}`}>By provider, by month, and who to call →</Link>
        </div>
        <table className="table">
          <thead><tr><th className="text-right">Visits</th><th className="text-right">Booked before leaving</th><th className="text-right">Booked later</th><th className="text-right">Not booked</th><th className="text-right">Rate</th><th className="text-right">Still to book</th></tr></thead>
          <tbody className="tabular-nums">
            <tr>
              <td className="text-right">{reappt.visits}</td>
              <td className="text-right">{reappt.reappointed}</td>
              <td className="text-right">{reappt.bookedLater}</td>
              <td className="text-right">{reappt.notBooked}</td>
              <td className={`text-right font-semibold ${reappt.ratePct == null ? "text-muted" : reappt.ratePct >= REAPPOINT_TARGET_PCT ? "text-accent" : reappt.ratePct < 70 ? "text-danger" : "text-warn"}`}>{reappt.ratePct == null ? "—" : `${reappt.ratePct}%`}</td>
              <td className={`text-right ${hyg.call.length ? "text-warn" : "text-muted"}`}>{hyg.call.length}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div className="card overflow-hidden">
        <div className="flex items-baseline border-b border-line px-4 py-2.5">
          <h2 className="text-[13px] font-semibold">Accounts receivable aging (all accounts, as of {formatDate(ctx.today)})</h2>
          <span className="ml-auto">
            <CsvButton
              name="Accounts receivable aging"
              today={ctx.today}
              header={["0-30", "31-60", "61-90", "90+", "Credits", "Balance", "Accounts with a balance"]}
              rows={[[dollars(aging.current), dollars(aging.d31_60), dollars(aging.d61_90), dollars(aging.over90), dollars(-aging.credit), dollars(aging.balance), aging.accounts]]}
            />
          </span>
        </div>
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
