import { Letterhead, addressLines } from "@/components/letterhead";
import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";
import type { schema as s } from "@/db";

type Practice = Parameters<typeof Letterhead>[0]["practice"];
type Statement = typeof s.statements.$inferSelect;
type Guarantor = Pick<typeof s.patients.$inferSelect, "firstName" | "lastName" | "chartNo" | "address1" | "city" | "state" | "zip">;

/**
 * One patient statement, sized for US letter and a #10 double-window envelope:
 * practice return address top-left, guarantor address below it, and a tear-off
 * remittance stub at the bottom. Used for printing and for emailed statements.
 */
export function StatementDocument({ practice, st, g, stub = true }: { practice: Practice; st: Statement; g: Guarantor; stub?: boolean }) {
  return (
    <article className="card flex flex-col gap-4 p-4 sm:p-8 print:min-h-[10in] print:break-after-page print:rounded-none print:border-0 print:p-0">
      <Letterhead
        practice={practice}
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

      <div className="overflow-x-auto">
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
      </div>

      <div className="grid grid-cols-1 gap-6 sm:grid-cols-[1fr_auto]">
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
      {st.plan && (
        <div className="rounded-md border border-line px-3 py-2 text-[12px]">
          <span className="font-semibold">Payment plan:</span> {money(st.plan.installmentCents)} {st.plan.frequency === "monthly" ? "a month" : st.plan.frequency === "weekly" ? "a week" : "every 2 weeks"}
          {st.plan.nextDueOn && <>, next due {formatDate(st.plan.nextDueOn)}</>}. {money(st.plan.balanceCents)} left on the plan
          {st.plan.pastDueCents > 0 && <>, <span className="font-semibold">{money(st.plan.pastDueCents)} past due</span></>}. {st.plan.dueNowCents > 0 ? <>The amount due includes {money(st.plan.dueNowCents)} for your plan; the rest of the plan balance isn&apos;t due yet.</> : <>Nothing on your plan is due yet.</>}
        </div>
      )}
      {st.pendingInsuranceCents > 0 && (
        <p className="text-[11px] text-muted">Insurance amounts are estimates. If your plan pays less than estimated, the difference will appear on a later statement.</p>
      )}
      {st.message && <p className="rounded-md bg-bg px-3 py-2 text-[12px] print:border print:border-line print:bg-transparent">{st.message}</p>}

      {stub && (
        <div className="mt-auto border-t-2 border-dashed border-line pt-4 text-[12px]">
          <div className="mb-2 text-[10px] text-muted uppercase">Detach and return with your payment</div>
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
            <div>
              <div className="font-medium">{g.firstName} {g.lastName}</div>
              <div>Account {g.chartNo} · Statement {formatDate(st.statementDate)}</div>
              <div className="mt-3 font-medium">Make checks payable to</div>
              <div>{practice.billingName || practice.name}</div>
              {addressLines(practice).map((l) => <div key={l}>{l}</div>)}
            </div>
            <dl className="grid grid-cols-[auto_1fr] items-end gap-x-3 gap-y-2.5">
              <dt>Amount due</dt><dd className="font-semibold tabular-nums">{money(st.amountDueCents)}</dd>
              <dt>Amount enclosed</dt><dd className="border-b border-ink">&nbsp;</dd>
              <dt>Card number</dt><dd className="border-b border-ink">&nbsp;</dd>
              <dt>Exp. / signature</dt><dd className="border-b border-ink">&nbsp;</dd>
            </dl>
          </div>
        </div>
      )}
    </article>
  );
}
