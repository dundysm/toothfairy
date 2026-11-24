"use client";

import { useState, useTransition } from "react";
import { payStatement } from "../actions";

const fmt = (c: number) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

/** "Pay now": the amount due, the full balance, or another amount; then off to the card processor's checkout. */
export function PayBox({ token, suggestedCents, balanceCents, testMode }: { token: string; suggestedCents: number; balanceCents: number; testMode: boolean }) {
  const [choice, setChoice] = useState<"due" | "all" | "other">("due");
  const [other, setOther] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const otherCents = Math.round(Number(other.replace(/[$,\s]/g, "")) * 100);
  const cents = choice === "due" ? suggestedCents : choice === "all" ? balanceCents : Number.isFinite(otherCents) ? otherCents : 0;
  const valid = cents >= 100 && cents <= balanceCents;
  return (
    <section className="card p-4 print:hidden" aria-labelledby="pay-h">
      <h2 id="pay-h" className="text-[15px] font-semibold">Pay online</h2>
      <div className="mt-2 grid gap-1.5 text-[14px]">
        <label className="flex items-center gap-2">
          <input type="radio" name="amt" checked={choice === "due"} onChange={() => setChoice("due")} />
          Amount due <span className="ml-auto font-medium tabular-nums">{fmt(suggestedCents)}</span>
        </label>
        {balanceCents !== suggestedCents && (
          <label className="flex items-center gap-2">
            <input type="radio" name="amt" checked={choice === "all"} onChange={() => setChoice("all")} />
            Full account balance <span className="ml-auto font-medium tabular-nums">{fmt(balanceCents)}</span>
          </label>
        )}
        <label className="flex items-center gap-2">
          <input type="radio" name="amt" checked={choice === "other"} onChange={() => setChoice("other")} />
          Another amount
          {choice === "other" && (
            <input className="input ml-auto w-28 text-right" inputMode="decimal" placeholder="$0.00" value={other} onChange={(e) => setOther(e.target.value)} autoFocus aria-label="Amount to pay" />
          )}
        </label>
      </div>
      {choice === "other" && other && !valid && <p className="mt-1 text-[12px] text-danger">Enter between $1.00 and {fmt(balanceCents)}.</p>}
      {error && <p className="mt-2 text-[13px] text-danger" role="alert">{error}</p>}
      <button
        className="btn btn-primary mt-3 w-full py-2.5 text-[15px]"
        disabled={pending || !valid}
        onClick={() =>
          start(async () => {
            const r = await payStatement(token, cents);
            if (r.ok) window.location.href = r.url;
            else setError(r.error);
          })
        }
      >
        {pending ? "Opening secure checkout…" : `Pay ${valid ? fmt(cents) : ""}`}
      </button>
      <p className="mt-2 text-center text-[11px] text-muted">
        {testMode ? "Test mode: no card will be charged." : "You'll enter your card on our payment processor's secure page. We never see your card number."}
      </p>
    </section>
  );
}
