"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { createPaymentPlan } from "@/app/payment-plan-actions";
import { addDays, formatDate } from "@/lib/dates";
import { money } from "@/lib/money";
import { aprLabel, checkTerms, disclosure, dueDate, FREQUENCIES, FREQUENCY_LABEL, MAX_GRACE_DAYS, termsFromForm, type Frequency, type PlanForm } from "@/lib/payment-plan";

const firstDueFor = (today: string, f: Frequency) => (f === "monthly" ? dueDate(today, "monthly", 1) : addDays(today, f === "weekly" ? 7 : 14));

/** Set up a payment plan for the account, with a live schedule and the Truth in Lending numbers. */
export function PlanDialog({ guarantorId, guarantorName, balanceCents, pendingInsuranceCents, today, onClose }: { guarantorId: number; guarantorName: string; balanceCents: number; pendingInsuranceCents: number; today: string; onClose: () => void }) {
  const router = useRouter();
  const patientShare = Math.max(0, balanceCents - pendingInsuranceCents);
  const [form, setForm] = useState<PlanForm>({
    principal: ((patientShare || balanceCents) / 100).toFixed(2),
    apr: "0",
    by: "count",
    count: "6",
    amount: "",
    frequency: "monthly",
    firstDueOn: firstDueFor(today, "monthly"),
    lateFee: "",
    graceDays: "10",
  });
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = (patch: Partial<PlanForm>) => setForm((f) => ({ ...f, ...patch }));

  const preview = useMemo(() => {
    try {
      const terms = termsFromForm(form);
      const rows = checkTerms(terms, balanceCents);
      return { terms, rows, d: disclosure(terms.principalCents, terms.aprBps, rows), error: null };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }, [form, balanceCents]);

  function changeFrequency(f: Frequency) {
    set({ frequency: f, firstDueOn: firstDueFor(today, f), graceDays: String(Math.min(Number(form.graceDays) || 0, MAX_GRACE_DAYS[f])) });
  }

  function submit() {
    start(async () => {
      const r = await createPaymentPlan({ guarantorId, form, startedOn: today, note });
      if (!r.ok) return setError(r.error);
      router.push(`/billing/plans/${r.id}`);
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/30 p-4" role="dialog" aria-modal="true" aria-label="Set up a payment plan">
      <div className="card my-8 w-full max-w-2xl p-5">
        <h2 className="text-[15px] font-semibold">Payment plan for {guarantorName}</h2>
        <p className="mt-0.5 text-[12px] text-muted">
          Account balance {money(balanceCents)}
          {pendingInsuranceCents > 0 && <> · insurance expected {money(pendingInsuranceCents)} · patient share {money(patientShare)}</>}
        </p>

        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-3">
            <div>
              <label className="label" htmlFor="pp-principal">Amount on the plan</label>
              <input id="pp-principal" className="input" inputMode="decimal" value={form.principal} onChange={(e) => set({ principal: e.target.value })} />
              <p className="mt-0.5 text-[11px] text-muted">Take any down payment first, as a normal payment. New charges later aren&apos;t part of the plan.</p>
            </div>
            <div>
              <label className="label" htmlFor="pp-frequency">Payments</label>
              <select id="pp-frequency" className="input" value={form.frequency} onChange={(e) => changeFrequency(e.target.value as Frequency)}>
                {FREQUENCIES.map((f) => <option key={f} value={f}>{FREQUENCY_LABEL[f]}</option>)}
              </select>
            </div>
            <fieldset className="flex flex-col gap-1.5">
              <legend className="label">Set by</legend>
              <label className="flex items-center gap-2 text-[13px]">
                <input type="radio" name="pp-by" checked={form.by === "count"} onChange={() => set({ by: "count" })} />
                <span className="w-32">Number of payments</span>
                <input aria-label="Number of payments" className="input w-20 py-1" inputMode="numeric" value={form.count} disabled={form.by !== "count"} onChange={(e) => set({ count: e.target.value })} />
              </label>
              <label className="flex items-center gap-2 text-[13px]">
                <input type="radio" name="pp-by" checked={form.by === "amount"} onChange={() => set({ by: "amount" })} />
                <span className="w-32">Payment amount</span>
                <input aria-label="Payment amount" className="input w-24 py-1" inputMode="decimal" placeholder="0.00" value={form.amount} disabled={form.by !== "amount"} onChange={(e) => set({ amount: e.target.value })} />
              </label>
            </fieldset>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="label" htmlFor="pp-first">First payment due</label>
                <input id="pp-first" type="date" className="input" min={today} value={form.firstDueOn} onChange={(e) => set({ firstDueOn: e.target.value })} />
              </div>
              <div>
                <label className="label" htmlFor="pp-apr">Interest (APR %)</label>
                <input id="pp-apr" className="input" inputMode="decimal" value={form.apr} onChange={(e) => set({ apr: e.target.value })} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="label" htmlFor="pp-late">Late fee</label>
                <input id="pp-late" className="input" inputMode="decimal" placeholder="None" value={form.lateFee} onChange={(e) => set({ lateFee: e.target.value })} />
              </div>
              <div>
                <label className="label" htmlFor="pp-grace">Late after (days)</label>
                <input id="pp-grace" className="input" inputMode="numeric" value={form.graceDays} onChange={(e) => set({ graceDays: e.target.value })} />
              </div>
            </div>
            <div>
              <label className="label" htmlFor="pp-note">Note (prints on the agreement)</label>
              <input id="pp-note" className="input" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
            </div>
          </div>

          <div className="flex flex-col gap-3 rounded-md bg-bg p-3">
            {preview.error ? (
              <p className="text-[13px] text-warn">{preview.error}</p>
            ) : (
              <>
                <dl className="grid grid-cols-2 gap-2 text-[12px]">
                  {[
                    ["APR", aprLabel(preview.d!.aprBps)],
                    ["Finance charge", money(preview.d!.financeChargeCents)],
                    ["Amount financed", money(preview.d!.amountFinancedCents)],
                    ["Total of payments", money(preview.d!.totalOfPaymentsCents)],
                  ].map(([k, v]) => (
                    <div key={k} className="rounded bg-panel px-2 py-1.5">
                      <dt className="text-[11px] text-muted">{k}</dt>
                      <dd className="font-semibold tabular-nums">{v}</dd>
                    </div>
                  ))}
                </dl>
                <p className="text-[13px]">
                  {preview.rows!.length} payment{preview.rows!.length === 1 ? "" : "s"} of {money(preview.terms!.installmentCents)}
                  {preview.rows!.at(-1)!.paymentCents !== preview.terms!.installmentCents && <> (last one {money(preview.rows!.at(-1)!.paymentCents)})</>}, {formatDate(preview.rows![0].dueOn)} to {formatDate(preview.rows!.at(-1)!.dueOn)}.
                </p>
                <div className="max-h-48 overflow-y-auto">
                  <table className="table text-[11.5px]">
                    <thead><tr><th>#</th><th>Due</th><th className="text-right">Payment</th><th className="text-right">Left</th></tr></thead>
                    <tbody>
                      {preview.rows!.map((r) => (
                        <tr key={r.n}><td>{r.n}</td><td>{formatDate(r.dueOn)}</td><td className="text-right tabular-nums">{money(r.paymentCents)}</td><td className="text-right tabular-nums">{money(r.balanceAfterCents)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {preview.d!.aprBps > 0 && <p className="text-[11px] text-muted">Charging interest makes this a consumer credit agreement: the patient gets the Truth in Lending numbers above on the printed agreement. Check your state&apos;s rate limits.</p>}
              </>
            )}
          </div>
        </div>

        {error && <p className="mt-3 text-[13px] text-danger">{error}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button className="btn" onClick={onClose} disabled={pending}>Cancel</button>
          <button className="btn btn-primary" onClick={submit} disabled={pending || !!preview.error}>{pending ? "Setting up…" : "Set up plan"}</button>
        </div>
      </div>
    </div>
  );
}
