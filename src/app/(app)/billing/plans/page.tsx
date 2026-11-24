import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { BillingTabs } from "@/components/billing-tabs";
import { NoAccess } from "@/components/no-access";
import { listPlans, pendingPlanCharges } from "@/db/payment-plans";
import { formatDate, localISODate } from "@/lib/dates";
import { money } from "@/lib/money";
import { aprLabel, FREQUENCY_LABEL } from "@/lib/payment-plan";
import { getContext } from "@/lib/session";
import { PostPlanCharges } from "./post-plan-charges";

export const metadata: Metadata = { title: "Payment plans" };

const VIEWS = [
  { key: "active", label: "Active" },
  { key: "behind", label: "Behind" },
  { key: "ended", label: "Paid off & cancelled" },
] as const;
type View = (typeof VIEWS)[number]["key"];

export default function PlansPage({ searchParams }: PageProps<"/billing/plans">) {
  return (
    <div className="flex flex-col">
      <BillingTabs active="plans" />
      <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
        <Plans searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Plans({ searchParams }: Pick<PageProps<"/billing/plans">, "searchParams">) {
  const ctx = await getContext();
  if (!ctx.can("ledger.view")) return <NoAccess role={ctx.user.role} what="payment plans" />;
  const sp = await searchParams;
  const view: View = VIEWS.some((v) => v.key === sp.view) ? (sp.view as View) : "active";
  const [active, ended, pending] = await Promise.all([listPlans(ctx.db, ctx.practiceId, ctx.today, false), view === "ended" ? listPlans(ctx.db, ctx.practiceId, ctx.today, true) : null, pendingPlanCharges(ctx.db, ctx.practiceId, ctx.today)]);
  const behind = active.filter((r) => r.summary.state.pastDueCents > 0);
  const rows = view === "ended" ? ended! : view === "behind" ? behind : active;
  const totals = {
    left: active.reduce((a, r) => a + Math.max(0, r.summary.state.balanceCents), 0),
    behind: behind.reduce((a, r) => a + r.summary.state.pastDueCents, 0),
    nextMonth: active.reduce((a, r) => a + (r.summary.state.nextDue?.cents ?? 0), 0),
  };

  return (
    <div className="flex flex-col gap-4 p-6">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Active plans" value={String(active.length)} />
        <Stat label="Still owed on plans" value={money(totals.left)} />
        <Stat label="Next installments" value={money(totals.nextMonth)} />
        <Stat label={`Behind (${behind.length})`} value={money(totals.behind)} danger={totals.behind > 0} />
      </div>

      <section className="card overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2">
          <nav className="flex gap-1">
            {VIEWS.map((v) => (
              <Link key={v.key} href={`/billing/plans?view=${v.key}`} className={`rounded-md px-2.5 py-1 text-[13px] font-medium ${view === v.key ? "bg-accent-soft text-accent" : "text-muted hover:text-ink"}`}>
                {v.label}
                {v.key === "behind" && behind.length > 0 && <span className="ml-1 rounded bg-danger-soft px-1 text-[11px] text-danger">{behind.length}</span>}
              </Link>
            ))}
          </nav>
          {ctx.can("ledger.post") && <PostPlanCharges count={pending.count} cents={pending.cents} />}
        </div>
        <div className="overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <th>Account</th>
                <th>Started</th>
                <th className="text-right">Financed</th>
                <th>Payments</th>
                <th className="text-right">Paid</th>
                <th className="text-right">Left</th>
                <th>{view === "ended" ? "Ended" : "Next due"}</th>
                <th className="text-right">Behind</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ plan, name, chartNo, summary: { state } }) => (
                <tr key={plan.id}>
                  <td>
                    <Link className="font-medium hover:underline" href={`/billing/plans/${plan.id}`}>{name}</Link>
                    <span className="ml-1 text-xs text-muted">#{chartNo}</span>
                    {!plan.signedAt && plan.status === "active" && <span className="ml-2 rounded bg-warn-soft px-1.5 py-0.5 text-[11px] font-medium text-warn">Not signed</span>}
                  </td>
                  <td className="whitespace-nowrap">{formatDate(plan.startedOn)}</td>
                  <td className="text-right tabular-nums">{money(plan.principalCents)}</td>
                  <td className="whitespace-nowrap text-[12px]">
                    {plan.installments} × {money(plan.installmentCents)} {FREQUENCY_LABEL[plan.frequency].toLowerCase()}
                    {plan.aprBps > 0 && <span className="text-muted"> · {aprLabel(plan.aprBps)} APR</span>}
                  </td>
                  <td className="text-right tabular-nums">{money(state.paidCents)}</td>
                  <td className="text-right tabular-nums">{money(Math.max(0, state.balanceCents))}</td>
                  <td className="whitespace-nowrap text-[12px]">
                    {view === "ended" ? (
                      <>{plan.endedAt ? formatDate(localISODate(plan.endedAt, ctx.practice.timezone)) : "—"} <span className="text-muted">· {plan.status === "completed" ? "paid off" : plan.endReason}</span></>
                    ) : state.nextDue ? (
                      <>{money(state.nextDue.cents)} on {formatDate(state.nextDue.dueOn)}</>
                    ) : (
                      <span className="text-muted">All due</span>
                    )}
                  </td>
                  <td className={`text-right tabular-nums ${state.pastDueCents > 0 && view !== "ended" ? `font-medium ${state.late ? "text-danger" : "text-warn"}` : "text-muted"}`}>
                    {view !== "ended" && state.pastDueCents > 0 ? money(state.pastDueCents) : "—"}
                  </td>
                </tr>
              ))}
              {!rows.length && (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-muted">
                    {view === "behind" ? "Nobody is behind on a plan." : view === "ended" ? "No finished plans yet." : "No payment plans yet. Set one up from a patient's Ledger tab."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
      <p className="text-[12px] text-muted">
        Interest and late fees post on their own every day when the scheduled job runs, and before any statement is made. A plan is &ldquo;behind&rdquo; when payments toward it don&apos;t cover the installments due so far; red means past the grace period.
      </p>
    </div>
  );
}

function Stat({ label, value, danger }: { label: string; value: string; danger?: boolean }) {
  return (
    <div className="card px-4 py-3">
      <div className="text-[11px] text-muted">{label}</div>
      <div className={`text-[18px] font-semibold tabular-nums ${danger ? "text-danger" : ""}`}>{value}</div>
    </div>
  );
}
