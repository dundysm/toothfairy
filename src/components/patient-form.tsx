"use client";

import { useActionState } from "react";
import type { ActionResult } from "@/app/actions";

type Patient = {
  id?: number;
  firstName?: string;
  lastName?: string;
  preferredName?: string | null;
  birthDate?: string | null;
  sex?: string;
  phone?: string | null;
  email?: string | null;
  address1?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  primaryProviderId?: number | null;
  medicalAlerts?: string | null;
  allergies?: string | null;
  notes?: string | null;
  contactPref?: string | null;
  textOk?: boolean;
  emailOk?: boolean;
  statementByEmail?: boolean;
  statementByText?: boolean;
  noFinanceCharges?: boolean;
  guarantorId?: number | null;
};

export function PatientForm(props: {
  action: (prev: ActionResult | null, form: FormData) => Promise<ActionResult>;
  providers: { id: number; label: string }[];
  patient?: Patient;
  guarantor?: { id: number; name: string } | null;
  submitLabel: string;
  readOnly?: boolean;
  /** the patient's email address is on the blocked list (unsubscribed, bounced…) */
  emailBlocked?: string | null;
}) {
  const { action, providers, patient = {}, guarantor, submitLabel, readOnly = false, emailBlocked } = props;
  const isGuarantor = !patient.id || !patient.guarantorId || patient.guarantorId === patient.id;
  const [state, formAction, pending] = useActionState(action, null);

  const field = (name: keyof Patient, label: string, opts: { type?: string; span?: number; placeholder?: string } = {}) => (
    <div style={{ gridColumn: `span ${opts.span ?? 1}` }}>
      <label className="label" htmlFor={name}>{label}</label>
      <input id={name} name={name} type={opts.type ?? "text"} className="input" defaultValue={(patient[name] as string | undefined) ?? ""} placeholder={opts.placeholder} />
    </div>
  );

  return (
    <form action={formAction} className="card max-w-3xl p-5">
      {patient.id && <input type="hidden" name="id" value={patient.id} />}
      {/* disabled fieldset makes every control read-only for roles without patients.edit */}
      <fieldset disabled={readOnly} className="contents">
      <input type="hidden" name="guarantorId" value={guarantor?.id ?? ""} />
      {guarantor && (
        <p className="mb-4 rounded-md bg-accent-soft px-3 py-2 text-[13px] text-accent">
          Adding to the family of <strong>{guarantor.name}</strong> (guarantor pays the account).
        </p>
      )}

      <fieldset className="grid grid-cols-4 gap-3">
        <legend className="mb-2 text-xs font-semibold tracking-wide text-muted uppercase">Patient</legend>
        {field("firstName", "First name *")}
        {field("lastName", "Last name *")}
        {field("preferredName", "Preferred name")}
        {field("birthDate", "Birth date", { type: "date" })}
        <div>
          <label className="label" htmlFor="sex">Sex</label>
          <select id="sex" name="sex" className="input" defaultValue={patient.sex ?? "U"}>
            <option value="F">Female</option>
            <option value="M">Male</option>
            <option value="X">Non-binary</option>
            <option value="U">Unspecified</option>
          </select>
        </div>
        <div style={{ gridColumn: "span 2" }}>
          <label className="label" htmlFor="primaryProviderId">Primary provider</label>
          <select id="primaryProviderId" name="primaryProviderId" className="input" defaultValue={patient.primaryProviderId ?? ""}>
            <option value="">—</option>
            {providers.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </div>
      </fieldset>

      <fieldset className="mt-5 grid grid-cols-4 gap-3">
        <legend className="mb-2 text-xs font-semibold tracking-wide text-muted uppercase">Contact</legend>
        {field("phone", "Phone", { type: "tel" })}
        {field("email", "Email", { type: "email", span: 2 })}
        <div />
        {field("address1", "Address", { span: 2 })}
        {field("city", "City")}
        <div className="grid grid-cols-2 gap-2">
          {field("state", "State")}
          {field("zip", "ZIP")}
        </div>
        <div>
          <label className="label" htmlFor="contactPref">Prefers</label>
          <select id="contactPref" name="contactPref" className="input" defaultValue={patient.contactPref ?? ""}>
            <option value="">No preference</option>
            <option value="text">Text</option>
            <option value="email">Email</option>
            <option value="phone">Phone call</option>
          </select>
        </div>
        <label className="col-span-2 flex items-start gap-2 pt-5 text-[13px]">
          <input type="checkbox" name="textOk" defaultChecked={patient.textOk ?? false} className="mt-0.5" />
          <span>Agreed to appointment texts <span className="text-xs text-muted">(needed before we text them)</span></span>
        </label>
        <label className="flex items-start gap-2 pt-5 text-[13px]">
          <input type="checkbox" name="emailOk" defaultChecked={patient.emailOk ?? true} className="mt-0.5" />
          <span>Email OK</span>
        </label>
        {isGuarantor && (
          <label className="col-span-2 flex items-start gap-2 text-[13px]">
            <input type="checkbox" name="statementByEmail" defaultChecked={patient.statementByEmail ?? false} className="mt-0.5" />
            <span>Email statements instead of mailing them <span className="text-xs text-muted">(a secure link; opened with this person&apos;s date of birth)</span></span>
          </label>
        )}
        {isGuarantor && (
          <label className="col-span-2 flex items-start gap-2 text-[13px]">
            <input type="checkbox" name="statementByText" defaultChecked={patient.statementByText ?? false} className="mt-0.5" />
            <span>Text statements <span className="text-xs text-muted">(the same link by text, with a Pay button when online payments are on; needs text consent)</span></span>
          </label>
        )}
        {isGuarantor && (
          <label className="col-span-2 flex items-start gap-2 text-[13px]">
            <input type="checkbox" name="noFinanceCharges" defaultChecked={patient.noFinanceCharges ?? false} className="mt-0.5" />
            <span>No finance charges on this account <span className="text-xs text-muted">(skipped by the monthly finance charge run)</span></span>
          </label>
        )}
        {emailBlocked && <p className="col-span-4 rounded-md bg-warn-soft px-3 py-2 text-[12px] text-warn">{emailBlocked}</p>}
      </fieldset>

      <fieldset className="mt-5 grid grid-cols-2 gap-3">
        <legend className="mb-2 text-xs font-semibold tracking-wide text-muted uppercase">Medical</legend>
        <div>
          <label className="label" htmlFor="medicalAlerts">Medical alerts (shown in red everywhere)</label>
          <textarea id="medicalAlerts" name="medicalAlerts" rows={2} className="input" defaultValue={patient.medicalAlerts ?? ""} placeholder="e.g. Premedicate — joint replacement" />
        </div>
        <div>
          <label className="label" htmlFor="allergies">Allergies</label>
          <textarea id="allergies" name="allergies" rows={2} className="input" defaultValue={patient.allergies ?? ""} />
        </div>
        <div className="col-span-2">
          <label className="label" htmlFor="notes">Notes</label>
          <textarea id="notes" name="notes" rows={2} className="input" defaultValue={patient.notes ?? ""} />
        </div>
      </fieldset>

      {state && !state.ok && <p className="mt-4 text-[13px] text-danger">{state.error}</p>}
      {state?.ok && <p className="mt-4 text-[13px] text-accent">Saved.</p>}

      </fieldset>
      {!readOnly && (
        <div className="mt-5 flex justify-end">
          <button className="btn btn-primary" disabled={pending}>{pending ? "Saving…" : submitLabel}</button>
        </div>
      )}
    </form>
  );
}
