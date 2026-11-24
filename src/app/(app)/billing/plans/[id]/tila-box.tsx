import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";
import { aprLabel, FREQUENCY_LABEL } from "@/lib/payment-plan";
import type { schema as s } from "@/db";

type Plan = Pick<typeof s.paymentPlans.$inferSelect, "installments" | "installmentCents" | "frequency" | "firstDueOn" | "lateFeeCents" | "graceDays">;

/** The federal Truth in Lending box: the four numbers, then the payment schedule and late charge. */
export function TilaBox({ d, plan, lastPaymentCents }: { d: { amountFinancedCents: number; financeChargeCents: number; totalOfPaymentsCents: number; aprBps: number }; plan: Plan; lastPaymentCents?: number }) {
  const cells: [string, string, string][] = [
    ["Annual percentage rate", "The cost of your credit as a yearly rate.", aprLabel(d.aprBps)],
    ["Finance charge", "The dollar amount the credit will cost you.", money(d.financeChargeCents)],
    ["Amount financed", "The amount of credit provided to you or on your behalf.", money(d.amountFinancedCents)],
    ["Total of payments", "The amount you will have paid after you have made all payments as scheduled.", money(d.totalOfPaymentsCents)],
  ];
  const last = lastPaymentCents ?? plan.installmentCents;
  return (
    <section className="card overflow-hidden print:rounded-none print:border-ink">
      <div className="grid grid-cols-2 border-b border-line sm:grid-cols-4 print:grid-cols-4 print:border-ink">
        {cells.map(([title, help, value], i) => (
          <div key={title} className={`px-3 py-2.5 ${i ? "border-l border-line print:border-ink" : ""} ${i === 2 ? "max-sm:border-l-0 print:border-l" : ""} ${i < 2 ? "max-sm:border-b max-sm:border-line print:border-b-0" : ""}`}>
            <div className="text-[12px] font-semibold">{title}</div>
            <div className="text-[10.5px] leading-snug text-muted">{help}</div>
            <div className="mt-1 text-[16px] font-semibold tabular-nums">{value}</div>
          </div>
        ))}
      </div>
      <div className="px-3 py-2 text-[12px] leading-relaxed">
        <span className="font-semibold">Payment schedule:</span>{" "}
        {plan.installments > 1 ? (
          <>
            {plan.installments - 1} payment{plan.installments - 1 === 1 ? "" : "s"} of {money(plan.installmentCents)} {FREQUENCY_LABEL[plan.frequency].toLowerCase()} starting {formatDate(plan.firstDueOn)}, and a final payment of {money(last)}.
          </>
        ) : (
          <>one payment of {money(last)} due {formatDate(plan.firstDueOn)}.</>
        )}
        {plan.lateFeeCents > 0 && (
          <>
            {" "}
            <span className="font-semibold">Late charge:</span> if a payment is more than {plan.graceDays} days late, you will be charged {money(plan.lateFeeCents)}.
          </>
        )}{" "}
        <span className="font-semibold">Prepayment:</span> you may pay off early without penalty; interest is charged only on what you still owe.
      </div>
    </section>
  );
}
