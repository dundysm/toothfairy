"use client";

import { useState, useTransition } from "react";
import { saveFinanceSettings } from "@/app/collection-actions";

export function FinanceSettings(props: { canEdit: boolean; enabled: boolean; apr: string; afterDays: number; minBalance: string; minCharge: string }) {
  const [enabled, setEnabled] = useState(props.enabled);
  const [apr, setApr] = useState(props.apr);
  const [afterDays, setAfterDays] = useState(String(props.afterDays));
  const [minBalance, setMinBalance] = useState(props.minBalance);
  const [minCharge, setMinCharge] = useState(props.minCharge);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const monthly = Number(apr) / 12;
  const off = !props.canEdit;

  function save() {
    start(async () => {
      const r = await saveFinanceSettings({ enabled, apr, afterDays: Number(afterDays), minBalance, minCharge });
      setMsg(r.ok ? { ok: true, text: "Saved" } : { ok: false, text: r.error });
    });
  }

  return (
    <aside className="card flex h-fit flex-col gap-3 p-4">
      <h2 className="text-[13px] font-semibold">Settings</h2>
      <label className="flex items-center gap-2 text-[13px]">
        <input type="checkbox" checked={enabled} disabled={off} onChange={(e) => setEnabled(e.target.checked)} />
        Charge finance charges
      </label>
      <div>
        <label className="label" htmlFor="fc-apr">Yearly rate (%)</label>
        <input id="fc-apr" className="input" inputMode="decimal" value={apr} disabled={off} onChange={(e) => setApr(e.target.value)} />
        {monthly > 0 && <p className="mt-0.5 text-[11px] text-muted">{monthly.toFixed(2)}% a month</p>}
      </div>
      <div>
        <label className="label" htmlFor="fc-after">Charge money older than</label>
        <select id="fc-after" className="input" value={afterDays} disabled={off} onChange={(e) => setAfterDays(e.target.value)}>
          {[30, 60, 90].map((d) => <option key={d} value={d}>{d} days</option>)}
        </select>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="label" htmlFor="fc-minbal">Skip balances under</label>
          <input id="fc-minbal" className="input" inputMode="decimal" value={minBalance} disabled={off} onChange={(e) => setMinBalance(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="fc-minchg">Minimum charge</label>
          <input id="fc-minchg" className="input" inputMode="decimal" value={minCharge} disabled={off} onChange={(e) => setMinCharge(e.target.value)} />
        </div>
      </div>
      <p className="text-[11px] text-muted">Mark an account &ldquo;no finance charges&rdquo; on the guarantor&apos;s Patient info. Many states cap rates and don&apos;t allow minimum charges; check before turning this on.</p>
      {props.canEdit ? (
        <div className="flex items-center gap-3">
          <button className="btn btn-primary btn-sm" disabled={pending} onClick={save}>{pending ? "Saving…" : "Save"}</button>
          {msg && <span className={`text-[13px] ${msg.ok ? "text-accent" : "text-danger"}`}>{msg.text}</span>}
        </div>
      ) : (
        <p className="text-[11px] text-muted">Only the practice owner can change these.</p>
      )}
    </aside>
  );
}
