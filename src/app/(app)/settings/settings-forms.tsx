"use client";

import { useActionState, useState, useTransition } from "react";
import { reopenBooks, saveStatementSettings } from "@/app/billing-actions";
import { updatePractice, updateProvider } from "@/app/practice-actions";

type Practice = {
  name: string;
  billingName: string | null;
  taxId: string | null;
  npi: string | null;
  address1: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  phone: string | null;
  submitterId: string | null;
};

export function PracticeForm({ practice }: { practice: Practice }) {
  const [state, action, pending] = useActionState(updatePractice, null);
  const f = (name: keyof Practice, label: string, opts: { span?: number; hint?: string; placeholder?: string } = {}) => (
    <div style={{ gridColumn: `span ${opts.span ?? 1}` }}>
      <label className="label" htmlFor={name}>{label}</label>
      <input id={name} name={name} className="input" defaultValue={practice[name] ?? ""} placeholder={opts.placeholder} />
      {opts.hint && <p className="mt-0.5 text-[11px] text-muted">{opts.hint}</p>}
    </div>
  );
  return (
    <form action={action} className="card grid grid-cols-4 gap-3 p-4">
      <h2 className="col-span-4 text-[13px] font-semibold">Billing identity</h2>
      {f("name", "Practice name (shown in the app)", { span: 2 })}
      {f("billingName", "Legal billing name", { span: 2, hint: "Exactly as registered with payers" })}
      {f("npi", "Organization NPI (type 2)", { hint: "10 digits" })}
      {f("taxId", "Tax ID (EIN)", { hint: "9 digits" })}
      {f("phone", "Phone")}
      {f("submitterId", "Clearinghouse submitter ID", { hint: "From your clearinghouse" })}
      {f("address1", "Billing street address", { span: 2 })}
      {f("city", "City")}
      <div className="grid grid-cols-2 gap-2">
        {f("state", "State", { placeholder: "MD" })}
        {f("zip", "ZIP")}
      </div>
      <div className="col-span-4 flex items-center justify-end gap-3">
        {state?.error && <span className="text-[13px] text-danger">{state.error}</span>}
        {state?.ok && <span className="text-[13px] text-accent">Saved.</span>}
        <button className="btn btn-primary" disabled={pending}>{pending ? "Saving…" : "Save"}</button>
      </div>
    </form>
  );
}

export function ProviderRow({ provider }: { provider: { id: number; firstName: string; lastName: string; abbr: string; npi: string | null; dea: string | null; license: string | null; kind: string; color: string } }) {
  const [state, action, pending] = useActionState(updateProvider, null);
  return (
    <form action={action} className="flex flex-wrap items-end gap-2 px-4 py-3">
      <input type="hidden" name="id" value={provider.id} />
      <span className="mb-2 inline-block h-3 w-3 rounded-full" style={{ background: provider.color }} />
      <div>
        <label className="label" htmlFor={`fn${provider.id}`}>First name</label>
        <input id={`fn${provider.id}`} name="firstName" className="input w-32" defaultValue={provider.firstName} />
      </div>
      <div>
        <label className="label" htmlFor={`ln${provider.id}`}>Last name</label>
        <input id={`ln${provider.id}`} name="lastName" className="input w-36" defaultValue={provider.lastName} />
      </div>
      <div>
        <label className="label" htmlFor={`ab${provider.id}`}>Abbrev.</label>
        <input id={`ab${provider.id}`} name="abbr" className="input w-20" defaultValue={provider.abbr} />
      </div>
      <div>
        <label className="label" htmlFor={`npi${provider.id}`}>NPI</label>
        <input id={`npi${provider.id}`} name="npi" className="input w-32 font-mono" defaultValue={provider.npi ?? ""} />
      </div>
      {provider.kind === "dentist" ? (
        <>
          <div>
            <label className="label" htmlFor={`dea${provider.id}`}>DEA #</label>
            <input id={`dea${provider.id}`} name="dea" className="input w-32 font-mono" defaultValue={provider.dea ?? ""} placeholder="for controlled Rx" />
          </div>
          <div>
            <label className="label" htmlFor={`lic${provider.id}`}>State license</label>
            <input id={`lic${provider.id}`} name="license" className="input w-28" defaultValue={provider.license ?? ""} />
          </div>
        </>
      ) : (
        <>
          <input type="hidden" name="dea" value={provider.dea ?? ""} />
          <input type="hidden" name="license" value={provider.license ?? ""} />
        </>
      )}
      <span className="mb-2 text-xs text-muted capitalize">{provider.kind}</span>
      <button className="btn btn-sm mb-0.5 ml-auto" disabled={pending}>{pending ? "Saving…" : "Save"}</button>
      {state?.error && <span className="w-full text-[12px] text-danger">{state.error}</span>}
      {state?.ok && <span className="w-full text-[12px] text-accent">Saved.</span>}
    </form>
  );
}

export function StatementSettingsForm({ message, dueDays }: { message: string; dueDays: number }) {
  const [state, action, pending] = useActionState(saveStatementSettings, null);
  return (
    <form action={action} className="card grid grid-cols-4 gap-3 p-4">
      <h2 className="col-span-4 text-[13px] font-semibold">Patient statements</h2>
      <div className="col-span-3">
        <label className="label" htmlFor="statementMessage">Default message</label>
        <input id="statementMessage" name="statementMessage" className="input" defaultValue={message} placeholder="e.g. Thank you for choosing us. Questions about your bill? Call the office." />
      </div>
      <div>
        <label className="label" htmlFor="statementDueDays">Payment due (days)</label>
        <input id="statementDueDays" name="statementDueDays" className="input" inputMode="numeric" defaultValue={dueDays} />
      </div>
      <div className="col-span-4 flex items-center justify-end gap-3">
        {state && !state.ok && <span className="text-[13px] text-danger">{state.error}</span>}
        {state?.ok && <span className="text-[13px] text-accent">Saved.</span>}
        <button className="btn btn-primary" disabled={pending}>{pending ? "Saving…" : "Save"}</button>
      </div>
    </form>
  );
}

export function BooksForm({ closedThrough }: { closedThrough: string }) {
  const [to, setTo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <div className="mt-3 flex flex-wrap items-end gap-2">
      <div>
        <label className="label" htmlFor="reopenTo">Reopen — keep closed through</label>
        <input id="reopenTo" type="date" className="input" max={closedThrough} value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      <button
        className="btn"
        disabled={pending}
        onClick={() => {
          if (!confirm(to ? `Reopen every day after ${to}? This is recorded in the audit log.` : "Reopen all closed days? This is recorded in the audit log.")) return;
          start(async () => {
            const r = await reopenBooks(to || null);
            setError(r.ok ? null : r.error);
          });
        }}
      >
        {to ? "Reopen later days" : "Reopen all"}
      </button>
      {error && <span className="text-[13px] text-danger">{error}</span>}
    </div>
  );
}
