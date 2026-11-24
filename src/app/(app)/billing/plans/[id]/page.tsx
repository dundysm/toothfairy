import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { schema as s } from "@/db";
import { BillingTabs } from "@/components/billing-tabs";
import { NoAccess } from "@/components/no-access";
import { summarizePlan } from "@/db/payment-plans";
import { addDays, formatDate, localISODate } from "@/lib/dates";
import { money } from "@/lib/money";
import { aprLabel, FREQUENCY_LABEL } from "@/lib/payment-plan";
import { getContext } from "@/lib/session";
import { PlanPanel } from "./plan-panel";
import { TilaBox } from "./tila-box";

export const metadata: Metadata = { title: "Payment plan" };

export default function PlanPage({ params }: PageProps<"/billing/plans/[id]">) {
  return (
    <div className="flex flex-col">
      <BillingTabs active="plans" />
      <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
        <Plan params={params} />
      </Suspense>
    </div>
  );
}

async function Plan({ params }: Pick<PageProps<"/billing/plans/[id]">, "params">) {
  const ctx = await getContext();
  if (!ctx.can("ledger.view")) return <NoAccess role={ctx.user.role} what="payment plans" />;
  const planId = Number((await params).id);
  if (!Number.isInteger(planId) || planId <= 0) notFound();
  const [row] = await ctx.db
    .select({ plan: s.paymentPlans, g: s.patients })
    .from(s.paymentPlans)
    .innerJoin(s.patients, eq(s.patients.id, s.paymentPlans.guarantorId))
    .where(and(eq(s.paymentPlans.practiceId, ctx.practiceId), eq(s.paymentPlans.id, planId)));
  if (!row) notFound();
  const { plan, g } = row;
  const sum = await summarizePlan(ctx.db, plan, ctx.today);
  const { state, rows } = sum;
  // which scheduled payments the money paid so far covers
  const cumulative: number[] = [];
  for (const r of rows) cumulative.push((cumulative.at(-1) ?? 0) + r.paymentCents);
  const status = rows.map((r, i) => {
    const cum = cumulative[i];
    if (state.paidCents >= cum) return { label: "Paid", cls: "text-accent" };
    if (state.paidCents > cum - r.paymentCents) return { label: `Part paid (${money(r.paymentCents - (cum - state.paidCents))})`, cls: "text-warn" };
    if (r.dueOn > ctx.today || plan.status !== "active") return { label: "", cls: "" };
    return addDays(r.dueOn, plan.graceDays) < ctx.today ? { label: "Late", cls: "font-medium text-danger" } : { label: "Due", cls: "font-medium text-warn" };
  });
  const STATUS = { active: "bg-accent-soft text-accent", completed: "bg-emerald-50 text-emerald-700", cancelled: "bg-slate-100 text-slate-500" } as const;

  return (
    <div className="grid grid-cols-1 gap-4 p-6 xl:grid-cols-[1fr_340px]">
      <div className="flex flex-col gap-4">
        <div>
          <Link href="/billing/plans" className="text-xs text-muted hover:underline">← Payment plans</Link>
          <h1 className="mt-1 flex flex-wrap items-center gap-2 text-[18px] font-semibold tracking-tight">
            Payment plan — <Link className="hover:underline" href={`/patients/${g.id}?tab=ledger`}>{g.firstName} {g.lastName}</Link>
            <span className={`rounded px-2 py-0.5 text-[12px] font-medium capitalize ${STATUS[plan.status]}`}>{plan.status === "completed" ? "Paid off" : plan.status}</span>
          </h1>
          <p className="text-[13px] text-muted">
            {money(plan.principalCents)} over {plan.installments} {FREQUENCY_LABEL[plan.frequency].toLowerCase()} payments of {money(plan.installmentCents)}
            {plan.aprBps > 0 ? ` at ${aprLabel(plan.aprBps)} APR` : ", no interest"} · agreed {formatDate(plan.startedOn)}
            {plan.lateFeeCents > 0 && ` · ${money(plan.lateFeeCents)} late fee after ${plan.graceDays} days`}
          </p>
          {plan.note && <p className="mt-1 text-[13px]">{plan.note}</p>}
          {plan.status !== "active" && plan.endReason && <p className="mt-1 text-[13px] text-muted">Ended {plan.endedAt ? formatDate(localISODate(plan.endedAt, ctx.practice.timezone)) : ""}: {plan.endReason}</p>}
        </div>

        <TilaBox d={plan.disclosure} plan={plan} lastPaymentCents={rows.at(-1)?.paymentCents} />

        <section className="card overflow-hidden">
          <h2 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Payment schedule</h2>
          <div className="overflow-x-auto">
            <table className="table">
              <thead><tr><th>#</th><th>Due</th><th className="text-right">Payment</th><th className="text-right">Interest</th><th className="text-right">Principal</th><th className="text-right">Balance after</th><th /></tr></thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.n}>
                    <td className="text-muted">{r.n}</td>
                    <td className="whitespace-nowrap">{formatDate(r.dueOn)}</td>
                    <td className="text-right tabular-nums">{money(r.paymentCents)}</td>
                    <td className="text-right tabular-nums text-muted">{money(r.interestCents)}</td>
                    <td className="text-right tabular-nums text-muted">{money(r.principalCents)}</td>
                    <td className="text-right tabular-nums">{money(r.balanceAfterCents)}</td>
                    <td className={`text-[12px] whitespace-nowrap ${status[i].cls}`}>{status[i].label}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="border-t border-line px-4 py-2 text-[11px] text-muted">The schedule assumes each payment is made on its due date. Interest is worked out on what is actually still owed, so paying early costs less and paying late costs more.</p>
        </section>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <section className="card overflow-hidden">
            <h2 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Payments toward the plan</h2>
            <table className="table">
              <thead><tr><th>Date</th><th>Payment</th><th className="text-right">To plan</th></tr></thead>
              <tbody>
                {sum.payments.map((p) => (
                  <tr key={p.paymentId}>
                    <td className="whitespace-nowrap">{formatDate(p.on)}</td>
                    <td><Link className="hover:underline" href={`/billing/payments/${p.paymentId}`}>#{p.paymentId}</Link> <span className="text-xs text-muted">{p.method}{p.reference ? ` ${p.reference}` : ""}{p.cents !== p.amountCents ? ` · ${money(p.amountCents)} total` : ""}</span></td>
                    <td className="text-right tabular-nums">{money(p.cents)}</td>
                  </tr>
                ))}
                {!sum.payments.length && <tr><td colSpan={3} className="py-4 text-center text-muted">No payments yet.</td></tr>}
              </tbody>
            </table>
          </section>
          <section className="card overflow-hidden">
            <h2 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Interest &amp; late fees posted</h2>
            <table className="table">
              <thead><tr><th>Date</th><th>Description</th><th className="text-right">Amount</th></tr></thead>
              <tbody>
                {sum.charges.map((c) => (
                  <tr key={c.id} className={c.reversed || c.isReversal ? "text-muted" : ""}>
                    <td className="whitespace-nowrap">{formatDate(c.postedOn)}</td>
                    <td className={c.reversed ? "line-through" : ""}>{c.description}</td>
                    <td className="text-right tabular-nums">{money(c.amountCents)}</td>
                  </tr>
                ))}
                {!sum.charges.length && <tr><td colSpan={3} className="py-4 text-center text-muted">{plan.aprBps || plan.lateFeeCents ? "Nothing posted yet." : "This plan has no interest or late fee."}</td></tr>}
              </tbody>
            </table>
          </section>
        </div>
      </div>

      <PlanPanel
        plan={{ id: plan.id, status: plan.status, signedName: plan.signedName, signedAt: plan.signedAt?.toISOString() ?? null, hasSignature: !!plan.signature }}
        state={state}
        interestCents={sum.interestCents}
        feesCents={sum.feesCents}
        principalCents={plan.principalCents}
        signerName={`${g.firstName} ${g.lastName}`}
        canPost={ctx.can("ledger.post")}
        timezone={ctx.practice.timezone}
      />
    </div>
  );
}
