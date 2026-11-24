import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { schema as s } from "@/db";
import { Letterhead, addressLines } from "@/components/letterhead";
import { NoAccess } from "@/components/no-access";
import { PrintButton } from "@/components/print-button";
import { amortize } from "@/lib/payment-plan";
import { termsOf } from "@/db/payment-plans";
import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";
import { audit, getContext } from "@/lib/session";
import { TilaBox } from "../tila-box";

export const metadata: Metadata = { title: "Payment plan agreement" };

export default function PlanAgreementPage({ params }: PageProps<"/billing/plans/[id]/print">) {
  return (
    <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
      <Agreement params={params} />
    </Suspense>
  );
}

async function Agreement({ params }: Pick<PageProps<"/billing/plans/[id]/print">, "params">) {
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
  const rows = amortize(termsOf(plan));
  const practice = ctx.practice;
  const creditor = practice.billingName || practice.name;
  await audit(ctx, "print", "payment_plan", plan.id);

  return (
    <div className="mx-auto max-w-[8.5in] p-6 print:max-w-none print:p-0">
      <div className="mb-4 flex items-center gap-3 print:hidden">
        <Link href={`/billing/plans/${plan.id}`} className="text-xs text-muted hover:underline">← Payment plan</Link>
        <div className="ml-auto"><PrintButton /></div>
      </div>
      <article className="card flex flex-col gap-4 p-6 text-[12.5px] leading-relaxed sm:p-8 print:rounded-none print:border-0 print:p-0">
        <Letterhead practice={practice} right={<><div className="text-[15px] font-semibold">Payment Plan Agreement</div><div>Date: {formatDate(plan.startedOn)}</div><div>Account: {g.chartNo}</div></>} />
        <div>
          <div className="font-medium">{g.firstName} {g.lastName}</div>
          {addressLines(g).map((l) => <div key={l}>{l}</div>)}
        </div>

        <p>
          You (the account holder named above) agree to pay {creditor} (&ldquo;we&rdquo;) the amount financed below, plus any finance charge, in the payments shown.
          This plan covers {money(plan.principalCents)} of the balance on your account. New charges after today are not part of this plan and are due when billed.
        </p>

        <TilaBox d={plan.disclosure} plan={plan} lastPaymentCents={rows.at(-1)?.paymentCents} />

        <table className="table text-[11.5px]">
          <thead><tr><th>#</th><th>Due date</th><th className="text-right">Payment</th><th className="text-right">Interest</th><th className="text-right">Principal</th><th className="text-right">Balance after</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.n}>
                <td>{r.n}</td>
                <td>{formatDate(r.dueOn)}</td>
                <td className="text-right tabular-nums">{money(r.paymentCents)}</td>
                <td className="text-right tabular-nums">{money(r.interestCents)}</td>
                <td className="text-right tabular-nums">{money(r.principalCents)}</td>
                <td className="text-right tabular-nums">{money(r.balanceAfterCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <ol className="list-decimal space-y-1 pl-5">
          <li>Payments can be made at the office, by mail, or online from your statement. Payments go first to any finance charge and late charge, then to the amount financed.</li>
          {plan.aprBps > 0 ? (
            <li>Interest is figured each payment period on the amount financed you still owe. If you pay early you pay less interest; if you pay late you pay more. The finance charge above assumes every payment is made on its due date.</li>
          ) : (
            <li>There is no interest on this plan as long as it stays in effect.</li>
          )}
          {plan.lateFeeCents > 0 && <li>If a payment is not made within {plan.graceDays} days of its due date, a late charge of {money(plan.lateFeeCents)} will be added for that payment.</li>}
          <li>You may pay the remaining balance at any time without penalty.</li>
          <li>If you miss payments, we may end this plan. Anything still owed would then be due in full and treated like any other unpaid balance, which may include referral to a collection agency.</li>
          <li>This plan does not change what your insurance pays. If insurance pays more or less than expected, the difference is handled on your account separately.</li>
        </ol>
        {plan.note && <p><span className="font-semibold">Notes:</span> {plan.note}</p>}

        <div className="mt-4 grid grid-cols-1 gap-8 sm:grid-cols-2 print:grid-cols-2">
          <div>
            {/* eslint-disable-next-line @next/next/no-img-element -- the signature is a data URL */}
            {plan.signature ? <img src={plan.signature} alt={`Signature of ${plan.signedName}`} className="h-14 object-contain" /> : <div className="h-14" />}
            <div className="border-t border-ink pt-1">Signature of account holder</div>
            <div className="text-muted">{plan.signedName ?? `${g.firstName} ${g.lastName}`}{plan.signedAt ? ` · signed ${plan.signedAt.toLocaleDateString("en-US", { timeZone: practice.timezone, month: "short", day: "numeric", year: "numeric" })}` : ""}</div>
          </div>
          <div>
            <div className="h-14" />
            <div className="border-t border-ink pt-1">For {creditor}</div>
            <div className="text-muted">Date</div>
          </div>
        </div>
        <p className="text-[11px] text-muted">Keep a copy of this agreement for your records. Questions? Call us{practice.phone ? ` at ${practice.phone}` : ""}.</p>
      </article>
    </div>
  );
}
