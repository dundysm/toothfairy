"use client";

import { useState, useTransition } from "react";
import { savePaymentSettings } from "@/app/payments-actions";

type Props = {
  enabled: boolean;
  accountId: string | null;
  processor: { name: "stripe" | "dev" | "none"; mode: "live" | "test" | null };
  webhookReady: boolean;
  origin: string;
};

export function PaymentsSettings(props: Props) {
  const [enabled, setEnabled] = useState(props.enabled);
  const [accountId, setAccountId] = useState(props.accountId ?? "");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const { processor } = props;
  return (
    <section id="payments" className="card scroll-mt-4 overflow-hidden">
      <div className="border-b border-line px-4 py-2.5">
        <h2 className="text-[13px] font-semibold">Online payments</h2>
        <p className="mt-0.5 text-xs text-muted">
          Emailed and texted statements get a Pay button (text-to-pay). Patients pay by card on the processor&apos;s secure checkout page; the payment posts to the family&apos;s ledger by itself, split oldest balance first, and the patient gets a receipt.
        </p>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 px-4 py-3 text-[13px]">
        <div className="rounded-md bg-bg px-3 py-2 text-[12px]">
          {processor.name === "stripe" ? (
            <>
              <strong>Processor: Stripe ({processor.mode === "live" ? "live" : "test mode"}).</strong>{" "}
              {props.webhookReady ? (
                <>Its webhook should point at <code className="font-mono">{props.origin}/api/payments/stripe</code> (checkout.session events).</>
              ) : (
                <>Set STRIPE_WEBHOOK_SECRET and point Stripe&apos;s webhook at <code className="font-mono">{props.origin}/api/payments/stripe</code>. (Payments are still recorded when patients come back from checkout.)</>
              )}
            </>
          ) : processor.name === "dev" ? (
            <>
              <strong>No card processor connected (test checkout).</strong> The Pay button opens a test page: no card is asked for and nothing is charged. To take real payments, set STRIPE_SECRET_KEY on the server.
            </>
          ) : (
            <>
              <strong>No card processor connected.</strong> Set STRIPE_SECRET_KEY on the server to take payments online.
            </>
          )}
        </div>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          <span className="font-medium">Let patients pay statements online</span>
        </label>
        <div>
          <label className="label" htmlFor="pay-acct">Practice&apos;s Stripe account (optional)</label>
          <input id="pay-acct" className="input w-72 max-w-full font-mono text-[12px]" value={accountId} onChange={(e) => setAccountId(e.target.value)} placeholder="acct_…" />
          <p className="mt-0.5 text-[11px] text-muted">For a practice with its own Stripe account connected to this server (Stripe Connect). Leave empty to use the server&apos;s Stripe account.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            className="btn btn-primary btn-sm"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await savePaymentSettings({ enabled, accountId });
                setMsg(r.ok ? { ok: true, text: "Saved" } : { ok: false, text: r.error });
              })
            }
          >
            Save
          </button>
          {msg && <span className={`text-[12px] ${msg.ok ? "text-accent" : "text-danger"}`} role="status">{msg.text}</span>}
        </div>
      </div>
    </section>
  );
}
