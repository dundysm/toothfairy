"use client";

import { useActionState, useEffect, useState, useTransition } from "react";
import { removeCoverage, saveCoverage, savePlan, type InsState } from "@/app/insurance-actions";
import type { BenefitSummary, CoverageRow, InsurancePlanRow } from "@/server/plans";
import { money } from "@/lib/money";

const CATEGORIES = ["diagnostic", "preventive", "restorative", "endodontics", "periodontics", "prosthodontics", "oral_surgery", "orthodontics", "adjunctive"];
const label = (c: string) => c.replace("_", " ");
const dollars = (cents: number | null | undefined) => (cents == null ? "" : (cents / 100).toFixed(2).replace(/\.00$/, ""));

type Props = {
  patientId: number;
  family: { id: number; name: string }[];
  coverage: CoverageRow[];
  benefits: BenefitSummary[];
  plans: InsurancePlanRow[];
  feeSchedules: { id: number; name: string }[];
  canEdit: boolean;
  year: number;
};

type Mode = { kind: "none" } | { kind: "coverage"; row?: CoverageRow; ordinal: number } | { kind: "plan"; plan?: InsurancePlanRow; thenOrdinal?: number };

export function InsurancePanel(props: Props) {
  const { patientId, family, coverage, benefits, plans, feeSchedules, canEdit, year } = props;
  const [mode, setMode] = useState<Mode>({ kind: "none" });
  const [newPlanId, setNewPlanId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const nextOrdinal = coverage.some((c) => c.ordinal === 1) ? 2 : 1;

  return (
    <div className="card overflow-hidden">
      <div className="flex items-center border-b border-line px-4 py-2.5">
        <h2 className="text-[13px] font-semibold">Insurance</h2>
        {canEdit && coverage.length < 2 && mode.kind === "none" && (
          <button className="btn btn-sm ml-auto" onClick={() => setMode({ kind: "coverage", ordinal: nextOrdinal })}>
            + Add {nextOrdinal === 1 ? "primary" : "secondary"}
          </button>
        )}
      </div>
      {error && <p className="px-4 pt-2 text-[13px] text-danger">{error}</p>}

      {coverage.length === 0 && mode.kind === "none" && <p className="px-4 py-6 text-center text-[13px] text-muted">No insurance on file — self-pay.</p>}

      <div className="divide-y divide-line">
        {coverage.map((c) => {
          const b = benefits.find((x) => x.ordinal === c.ordinal);
          const plan = plans.find((p) => p.id === c.planId);
          return (
            <div key={c.id} className="px-4 py-3 text-[13px]">
              <div className="flex items-start gap-2">
                <div>
                  <div className="font-medium">
                    {c.ordinal === 1 ? "Primary" : "Secondary"}: {c.carrier}
                    {c.planName && <span className="text-muted"> · {c.planName}</span>}
                  </div>
                  <div className="text-muted">
                    {c.employer ?? "—"} · Group {c.groupNumber ?? "—"} · Member {c.memberId ?? "—"}
                  </div>
                  <div className="text-muted">
                    Subscriber: {c.relationship === "self" ? "self" : `${c.subscriberName ?? "?"} (${c.relationship})`}
                  </div>
                </div>
                {canEdit && (
                  <div className="ml-auto flex gap-1">
                    <button className="btn btn-sm" onClick={() => setMode({ kind: "coverage", row: c, ordinal: c.ordinal })}>Edit</button>
                    {plan && <button className="btn btn-sm" onClick={() => setMode({ kind: "plan", plan })}>Edit plan</button>}
                    <button
                      className="btn btn-sm btn-danger"
                      disabled={pending}
                      onClick={() => {
                        if (!confirm(`Remove ${c.carrier} from this patient?`)) return;
                        start(async () => {
                          const r = await removeCoverage(c.id);
                          setError(r?.ok ? null : (r?.error ?? "Failed"));
                        });
                      }}
                    >
                      Remove
                    </button>
                  </div>
                )}
              </div>
              {b && (
                <div className="mt-2 grid grid-cols-2 gap-2 rounded-md bg-bg px-3 py-2 sm:grid-cols-4">
                  <Stat k="Annual max" v={c.annualMaxCents == null ? "None" : money(c.annualMaxCents)} />
                  <Stat k="Used this year" v={money(b.usedCents)} />
                  <Stat k="Remaining" v={b.remainingCents == null ? "—" : money(b.remainingCents)} strong />
                  <Stat k="Deductible met" v={c.deductibleCents == null ? "None" : `${money(b.deductibleMetCents)} / ${money(c.deductibleCents)}`} />
                </div>
              )}
              <div className="mt-2 flex flex-wrap gap-1">
                {Object.entries(c.coverage).map(([k, v]) => (
                  <span key={k} className="chip bg-slate-100 text-slate-700">{label(k)} {v}%</span>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      {mode.kind === "coverage" && (
        <CoverageForm
          key={`${mode.row?.id ?? "new"}-${newPlanId ?? ""}`}
          patientId={patientId}
          family={family}
          plans={plans}
          row={mode.row}
          ordinal={mode.ordinal}
          preselectPlanId={newPlanId}
          year={year}
          onNewPlan={() => setMode({ kind: "plan", thenOrdinal: mode.ordinal })}
          onDone={() => {
            setMode({ kind: "none" });
            setNewPlanId(null);
          }}
        />
      )}
      {mode.kind === "plan" && (
        <PlanForm
          plan={mode.plan}
          plans={plans}
          feeSchedules={feeSchedules}
          onCancel={() => setMode(mode.thenOrdinal ? { kind: "coverage", ordinal: mode.thenOrdinal } : { kind: "none" })}
          onSaved={(id) => {
            if (mode.thenOrdinal) {
              setNewPlanId(id);
              setMode({ kind: "coverage", ordinal: mode.thenOrdinal });
            } else setMode({ kind: "none" });
          }}
        />
      )}
    </div>
  );
}

function Stat({ k, v, strong }: { k: string; v: string; strong?: boolean }) {
  return (
    <div>
      <div className="text-[11px] text-muted">{k}</div>
      <div className={`tabular-nums ${strong ? "font-semibold text-accent" : ""}`}>{v}</div>
    </div>
  );
}

function CoverageForm(props: {
  patientId: number;
  family: { id: number; name: string }[];
  plans: InsurancePlanRow[];
  row?: CoverageRow;
  ordinal: number;
  preselectPlanId: number | null;
  year: number;
  onNewPlan: () => void;
  onDone: () => void;
}) {
  const { patientId, family, plans, row, ordinal, preselectPlanId, year, onNewPlan, onDone } = props;
  const [state, action, pending] = useActionState<InsState, FormData>(saveCoverage, null);
  const [relationship, setRelationship] = useState(row?.relationship ?? "self");
  useEffect(() => {
    if (state?.ok) onDone();
  }, [state, onDone]);
  const priorApplies = row?.priorYear === year;

  return (
    <form action={action} className="flex flex-col gap-3 border-t border-line bg-bg/60 px-4 py-4">
      <h3 className="text-[13px] font-semibold">{row ? "Edit coverage" : `Add ${ordinal === 1 ? "primary" : "secondary"} insurance`}</h3>
      <input type="hidden" name="coverageId" value={row?.id ?? ""} />
      <input type="hidden" name="patientId" value={patientId} />
      <input type="hidden" name="ordinal" value={row?.ordinal ?? ordinal} />
      <div>
        <label className="label" htmlFor="planId">Plan</label>
        <div className="flex gap-2">
          <select id="planId" name="planId" className="input" defaultValue={preselectPlanId ?? row?.planId ?? ""} required>
            <option value="">Choose the employer group plan…</option>
            {plans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.carrier}{p.planName ? ` ${p.planName}` : ""} — {p.employer ?? "no employer"} · group {p.groupNumber ?? "—"}
              </option>
            ))}
          </select>
          <button type="button" className="btn shrink-0" onClick={onNewPlan}>New plan</button>
        </div>
      </div>
      <div className="grid grid-cols-3 gap-2">
        <div>
          <label className="label" htmlFor="relationship">Patient is the subscriber&apos;s</label>
          <select id="relationship" name="relationship" className="input" value={relationship} onChange={(e) => setRelationship(e.target.value as typeof relationship)}>
            <option value="self">Self (own policy)</option>
            <option value="spouse">Spouse</option>
            <option value="child">Child</option>
            <option value="other">Other</option>
          </select>
        </div>
        <div>
          <label className="label" htmlFor="subscriberPatientId">Policy holder</label>
          <select id="subscriberPatientId" name="subscriberPatientId" className="input" defaultValue={row?.subscriberPatientId ?? patientId} key={relationship}>
            {(relationship === "self" ? family.filter((f) => f.id === patientId) : family.filter((f) => f.id !== patientId)).map((f) => (
              <option key={f.id} value={f.id}>{f.name}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="memberId">Member / subscriber ID</label>
          <input id="memberId" name="memberId" className="input" defaultValue={row?.memberId ?? ""} />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="label" htmlFor="priorUsed">Benefits used elsewhere this year ($)</label>
          <input id="priorUsed" name="priorUsed" className="input" inputMode="decimal" defaultValue={priorApplies ? dollars(row?.priorUsedCents) : ""} placeholder="0" />
        </div>
        <div>
          <label className="label" htmlFor="priorDeductibleMet">Deductible met elsewhere this year ($)</label>
          <input id="priorDeductibleMet" name="priorDeductibleMet" className="input" inputMode="decimal" defaultValue={priorApplies ? dollars(row?.priorDeductibleMetCents) : ""} placeholder="0" />
        </div>
      </div>
      {state && !state.ok && <p className="text-[13px] text-danger">{state.error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className="btn" onClick={onDone}>Cancel</button>
        <button className="btn btn-primary" disabled={pending}>{pending ? "Saving…" : "Save coverage"}</button>
      </div>
    </form>
  );
}

function PlanForm(props: { plan?: InsurancePlanRow; plans: InsurancePlanRow[]; feeSchedules: { id: number; name: string }[]; onCancel: () => void; onSaved: (id: number) => void }) {
  const { plan, plans, feeSchedules, onCancel, onSaved } = props;
  const [state, action, pending] = useActionState<InsState, FormData>(savePlan, null);
  useEffect(() => {
    if (state?.ok && state.id) onSaved(state.id);
  }, [state, onSaved]);
  const carriers = [...new Set(plans.map((p) => p.carrier))];
  const cov = plan?.coverage ?? { diagnostic: 100, preventive: 100, restorative: 80, endodontics: 80, periodontics: 80, oral_surgery: 80, prosthodontics: 50 };
  const exempt = plan?.deductibleExempt ?? ["diagnostic", "preventive"];

  return (
    <form action={action} className="flex flex-col gap-3 border-t border-line bg-bg/60 px-4 py-4">
      <h3 className="text-[13px] font-semibold">{plan ? "Edit insurance plan" : "New insurance plan"}</h3>
      {plan && plan.subscribers > 1 && (
        <p className="rounded-md bg-warn-soft px-2.5 py-1.5 text-[12px] text-warn">Shared by {plan.subscribers} patients — changes apply to all of them.</p>
      )}
      <input type="hidden" name="planId" value={plan?.id ?? ""} />
      <div className="grid grid-cols-3 gap-2">
        <div>
          <label className="label" htmlFor="carrierName">Carrier *</label>
          <input id="carrierName" name="carrierName" list="carriers" className="input" defaultValue={plan?.carrier ?? ""} required />
          <datalist id="carriers">{carriers.map((c) => <option key={c} value={c} />)}</datalist>
        </div>
        <div>
          <label className="label" htmlFor="payerId">Payer ID (e-claims)</label>
          <input id="payerId" name="payerId" className="input" defaultValue={plan?.payerId ?? ""} />
        </div>
        <div>
          <label className="label" htmlFor="planName">Plan name</label>
          <input id="planName" name="planName" className="input" defaultValue={plan?.planName ?? ""} placeholder="e.g. PPO Plus" />
        </div>
        <div>
          <label className="label" htmlFor="employer">Employer</label>
          <input id="employer" name="employer" className="input" defaultValue={plan?.employer ?? ""} />
        </div>
        <div>
          <label className="label" htmlFor="groupNumber">Group #</label>
          <input id="groupNumber" name="groupNumber" className="input" defaultValue={plan?.groupNumber ?? ""} />
        </div>
        <div>
          <label className="label" htmlFor="feeScheduleId">Fee schedule (PPO)</label>
          <select id="feeScheduleId" name="feeScheduleId" className="input" defaultValue={plan?.feeScheduleId ?? ""}>
            <option value="">Office fees (out of network)</option>
            {feeSchedules.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="annualMax">Annual max ($, blank = none)</label>
          <input id="annualMax" name="annualMax" className="input" inputMode="decimal" defaultValue={dollars(plan?.annualMaxCents ?? 150000)} />
        </div>
        <div>
          <label className="label" htmlFor="deductible">Deductible ($, blank = none)</label>
          <input id="deductible" name="deductible" className="input" inputMode="decimal" defaultValue={dollars(plan?.deductibleCents ?? 5000)} />
        </div>
      </div>
      <div>
        <div className="label">Coverage % by category (blank = not covered) · deductible waived</div>
        <div className="grid grid-cols-3 gap-x-4 gap-y-1.5">
          {CATEGORIES.map((c) => (
            <div key={c} className="flex items-center gap-2 text-[13px]">
              <span className="w-28 capitalize">{label(c)}</span>
              <input name={`cov_${c}`} className="input w-16 py-1 text-right" inputMode="numeric" defaultValue={cov[c] ?? ""} aria-label={`${label(c)} coverage percent`} />
              <span className="text-muted">%</span>
              <label className="ml-1 flex items-center gap-1 text-[11px] text-muted" title="Deductible doesn't apply">
                <input type="checkbox" name={`exempt_${c}`} defaultChecked={exempt.includes(c)} /> waived
              </label>
            </div>
          ))}
        </div>
      </div>
      {state && !state.ok && <p className="text-[13px] text-danger">{state.error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
        <button className="btn btn-primary" disabled={pending}>{pending ? "Saving…" : "Save plan"}</button>
      </div>
    </form>
  );
}
