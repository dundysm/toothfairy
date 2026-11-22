"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { createPredetermination } from "@/app/claim-actions";
import { useRouter } from "next/navigation";
import { acceptPlan, createPlan, moveToPlan, setPlanStatus, updatePlan, type PlanResult } from "@/app/plan-actions";
import { SignaturePad, type SignaturePadHandle } from "@/components/signature-pad";
import type { BenefitSummary, PlanWithEstimate } from "@/server/plans";
import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";
import { ESTIMATE_DISCLAIMER } from "@/lib/estimate";

const STATUS: Record<PlanWithEstimate["status"], { label: string; cls: string }> = {
  proposed: { label: "Proposed", cls: "bg-amber-50 text-amber-800" },
  accepted: { label: "Accepted", cls: "bg-emerald-50 text-emerald-700" },
  rejected: { label: "Declined", cls: "bg-slate-100 text-slate-500" },
  completed: { label: "Completed", cls: "bg-blue-50 text-blue-700" },
};

export function PlansTab(props: { patientId: number; plans: PlanWithEstimate[]; benefits: BenefitSummary[]; canEdit: boolean; canPreauth: boolean; patientName: string }) {
  const { patientId, plans, benefits, canEdit, canPreauth, patientName } = props;
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [signing, setSigning] = useState<PlanWithEstimate | null>(null);

  function run(fn: () => Promise<PlanResult>, confirmText?: string) {
    if (confirmText && !confirm(confirmText)) return;
    start(async () => {
      const r = await fn();
      setError(r.ok ? null : r.error);
    });
  }

  const openPlans = plans.filter((p) => p.status === "proposed").map((p) => ({ id: p.id, name: p.name }));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start gap-3">
        <BenefitsCard benefits={benefits} />
        <div className="ml-auto flex gap-2">
          {canEdit && (
            <button className="btn btn-primary" disabled={pending} onClick={() => run(() => createPlan(patientId, plans.length ? "Alternate plan" : "Treatment plan"))}>
              + New plan
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-[13px] text-danger">
          {error} <button className="ml-2 underline" onClick={() => setError(null)}>dismiss</button>
        </div>
      )}

      {!plans.length && (
        <div className="card p-8 text-center text-[13px] text-muted">
          No treatment plans yet. Chart procedures as <strong>Tx plan</strong> on the Chart tab and they&apos;ll land here.
        </div>
      )}

      {plans.map((plan) => (
        <PlanCard
          key={plan.id}
          plan={plan}
          patientId={patientId}
          openPlans={openPlans}
          canEdit={canEdit}
          canPreauth={canPreauth && benefits.length > 0}
          pending={pending}
          run={run}
          onSign={() => setSigning(plan)}
        />
      ))}

      {signing && <SignDialog plan={signing} patientName={patientName} onClose={() => setSigning(null)} />}
    </div>
  );
}

function BenefitsCard({ benefits }: { benefits: BenefitSummary[] }) {
  if (!benefits.length) return <div className="card px-4 py-3 text-[13px] text-muted">No insurance on file — estimates show the full fee as patient portion.</div>;
  return (
    <div className="flex flex-wrap gap-3">
      {benefits.map((b) => (
        <div key={b.ordinal} className="card px-4 py-2.5 text-[13px]">
          <div className="text-[11px] text-muted">{b.ordinal === 1 ? "Primary" : "Secondary"} · {b.label}</div>
          <div className="mt-0.5 flex gap-5">
            <div>
              <span className="text-muted">Max left </span>
              <strong className="tabular-nums">{b.remainingCents == null ? "No max" : money(b.remainingCents)}</strong>
              {b.annualMaxCents != null && <span className="text-[11px] text-muted"> of {money(b.annualMaxCents)}</span>}
            </div>
            {b.deductibleCents != null && (
              <div>
                <span className="text-muted">Deductible met </span>
                <strong className="tabular-nums">{money(b.deductibleMetCents)}</strong>
                <span className="text-[11px] text-muted"> of {money(b.deductibleCents)}</span>
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function PlanCard(props: {
  plan: PlanWithEstimate;
  patientId: number;
  openPlans: { id: number; name: string }[];
  canEdit: boolean;
  canPreauth: boolean;
  pending: boolean;
  run: (fn: () => Promise<PlanResult>, confirmText?: string) => void;
  onSign: () => void;
}) {
  const { plan, patientId, openPlans, canEdit, canPreauth, pending, run, onSign } = props;
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(plan.name);
  const [notes, setNotes] = useState(plan.notes ?? "");
  const est = new Map(plan.estimate.lines.map((l) => [l.id, l]));
  const phases = [...new Set(plan.lines.map((l) => l.phase))].sort((a, b) => a - b);
  const t = plan.estimate.totals;
  const editable = canEdit && plan.status === "proposed";
  const hasPpo = t.writeoffCents > 0;

  return (
    <section className={`card overflow-hidden ${plan.status === "rejected" ? "opacity-70" : ""}`}>
      <header className="flex flex-wrap items-start gap-3 border-b border-line px-4 py-3">
        <div className="min-w-0">
          {editing ? (
            <div className="flex flex-col gap-2">
              <input className="input w-72" value={name} onChange={(e) => setName(e.target.value)} aria-label="Plan name" />
              <textarea className="input w-[28rem]" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Notes shown on the presentation (optional)" />
              <div className="flex gap-2">
                <button className="btn btn-primary btn-sm" disabled={pending} onClick={() => { run(() => updatePlan({ planId: plan.id, name, notes })); setEditing(false); }}>Save</button>
                <button className="btn btn-sm" onClick={() => setEditing(false)}>Cancel</button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-2">
                <h3 className="text-[15px] font-semibold">{plan.name}</h3>
                <span className={`chip ${STATUS[plan.status].cls}`}>{STATUS[plan.status].label}</span>
                {editable && <button className="text-xs text-muted underline" onClick={() => setEditing(true)}>rename</button>}
              </div>
              <div className="text-xs text-muted">
                Created {formatDate(plan.createdOn)}
                {plan.decidedAt && ` · ${plan.status === "rejected" ? "Declined" : "Signed"} ${formatDate(plan.decidedOn)}`}
                {plan.witnessName && ` · with ${plan.witnessName}`}
              </div>
              {plan.notes && <p className="mt-1 max-w-xl text-[13px]">{plan.notes}</p>}
            </>
          )}
        </div>

        <dl className="ml-auto grid grid-cols-3 gap-x-5 text-right text-[13px]">
          <dt className="text-[11px] text-muted">Fees</dt>
          <dt className="text-[11px] text-muted">Insurance est.</dt>
          <dt className="text-[11px] font-medium text-accent">Patient est.</dt>
          <dd className="tabular-nums">{money(t.feeCents)}</dd>
          <dd className="tabular-nums">{money(t.insuranceCents)}</dd>
          <dd className="text-[15px] font-semibold tabular-nums">{money(t.patientCents)}</dd>
        </dl>

        <div className="flex w-full flex-wrap justify-end gap-2">
          <Link className="btn btn-sm" href={`/patients/${patientId}/plans/${plan.id}`}>Present / print</Link>
          {canPreauth && (plan.status === "proposed" || plan.status === "accepted") && plan.estimate.lines.length > 0 && (
            <button
              className="btn btn-sm"
              disabled={pending}
              onClick={() =>
                run(async () => {
                  const r = await createPredetermination(plan.id);
                  if (r.ok && r.id) router.push(`/claims/${r.id}`);
                  return r.ok ? { ok: true } : { ok: false, error: r.error };
                }, "Create a pre-authorization for the open procedures on this plan?")
              }
            >
              Send pre-auth
            </button>
          )}
          {canEdit && plan.status === "proposed" && plan.estimate.lines.length > 0 && (
            <button className="btn btn-primary btn-sm" disabled={pending} onClick={onSign}>Accept &amp; sign</button>
          )}
          {canEdit && plan.status === "proposed" && (
            <button className="btn btn-sm" disabled={pending} onClick={() => run(() => setPlanStatus(plan.id, "rejected"), `Mark "${plan.name}" as declined by the patient?`)}>Declined</button>
          )}
          {canEdit && (plan.status === "rejected" || plan.status === "accepted") && (
            <button
              className="btn btn-sm"
              disabled={pending}
              onClick={() =>
                run(
                  () => setPlanStatus(plan.id, "proposed"),
                  plan.status === "accepted" ? "Reopen this plan? The signature will be cleared and the patient will need to sign again." : undefined,
                )
              }
            >
              Reopen
            </button>
          )}
        </div>
      </header>

      <div className="overflow-x-auto">
      <table className="table">
        <thead>
          <tr>
            <th>Tooth</th>
            <th>Surf</th>
            <th>Code</th>
            <th>Description</th>
            <th className="text-right">Fee</th>
            {hasPpo && <th className="text-right">Allowed</th>}
            <th className="text-right">Ins. est.</th>
            <th className="text-right">Patient</th>
            {editable && <th>Move</th>}
          </tr>
        </thead>
        {phases.map((ph) => {
          const lines = plan.lines.filter((l) => l.phase === ph);
          const sub = lines.reduce(
            (a, l) => {
              const e = est.get(l.id);
              return e ? { fee: a.fee + e.feeCents, ins: a.ins + e.insuranceCents, pt: a.pt + e.patientCents } : a;
            },
            { fee: 0, ins: 0, pt: 0 },
          );
          return (
            <tbody key={ph}>
              <tr className="bg-bg">
                <td colSpan={4} className="text-xs font-semibold tracking-wide text-muted uppercase">Phase {ph}</td>
                <td className="text-right text-xs text-muted tabular-nums">{money(sub.fee)}</td>
                {hasPpo && <td />}
                <td className="text-right text-xs text-muted tabular-nums">{money(sub.ins)}</td>
                <td className="text-right text-xs font-medium tabular-nums">{money(sub.pt)}</td>
                {editable && <td />}
              </tr>
              {lines.map((l) => {
                const e = est.get(l.id);
                const done = l.status === "completed";
                return (
                  <tr key={l.id} className={done ? "text-muted" : ""}>
                    <td className="font-mono">{l.tooth ?? l.area ?? ""}</td>
                    <td className="font-mono">{l.surfaces ?? ""}</td>
                    <td className="font-mono text-xs">{l.code}</td>
                    <td>
                      {l.description}
                      {done && <span className="chip ml-2 bg-blue-50 text-blue-700">Done {formatDate(l.completedOn)}</span>}
                      {e && e.notes.length > 0 && <div className="text-[11px] text-muted">{e.notes.join(" · ")}</div>}
                    </td>
                    <td className="text-right tabular-nums">{money(l.feeCents)}</td>
                    {hasPpo && <td className="text-right tabular-nums">{e ? money(e.allowedCents) : ""}</td>}
                    <td className="text-right tabular-nums">{e ? money(e.insuranceCents) : ""}</td>
                    <td className="text-right font-medium tabular-nums">{e ? money(e.patientCents) : ""}</td>
                    {editable && (
                      <td>
                        {!done && (
                          <select
                            className="input w-40 py-0.5 text-xs"
                            value={`${plan.id}:${l.phase}`}
                            disabled={pending}
                            aria-label={`Move ${l.code}`}
                            onChange={(ev) => {
                              const [pid, phase] = ev.target.value.split(":").map(Number);
                              run(() => moveToPlan({ entryId: l.id, planId: pid, phase }));
                            }}
                          >
                            {[1, 2, 3, 4].map((n) => (
                              <option key={n} value={`${plan.id}:${n}`}>Phase {n}</option>
                            ))}
                            {openPlans
                              .filter((o) => o.id !== plan.id)
                              .map((o) => (
                                <option key={o.id} value={`${o.id}:1`}>→ {o.name}</option>
                              ))}
                          </select>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          );
        })}
        {!plan.lines.length && (
          <tbody>
            <tr>
              <td colSpan={9} className="py-6 text-center text-muted">
                Empty plan. On the Chart tab, pick <strong>Tx plan</strong> and choose this plan to add procedures.
              </td>
            </tr>
          </tbody>
        )}
      </table>
      </div>

      {hasPpo && (
        <div className="border-t border-line px-4 py-2 text-xs text-muted">
          In-network savings (contractual write-off): <strong className="text-ink">{money(t.writeoffCents)}</strong>
        </div>
      )}

      {plan.status === "accepted" && plan.signature && (
        <footer className="flex flex-wrap items-end gap-6 border-t border-line bg-emerald-50/40 px-4 py-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={plan.signature} alt={`Signature of ${plan.signedName}`} className="h-16 rounded border border-line bg-white" />
          <div className="text-[13px]">
            <div>Signed by <strong>{plan.signedName}</strong> on {plan.decidedAt && new Date(plan.decidedAt).toLocaleString()}</div>
            {plan.acceptedEstimate && (
              <div className="text-xs text-muted">
                Estimate at signing: fees {money(plan.acceptedEstimate.feeCents)} · insurance {money(plan.acceptedEstimate.insuranceCents)} · patient {money(plan.acceptedEstimate.patientCents)}
              </div>
            )}
          </div>
        </footer>
      )}
    </section>
  );
}

function SignDialog({ plan, patientName, onClose }: { plan: PlanWithEstimate; patientName: string; onClose: () => void }) {
  const pad = useRef<SignaturePadHandle>(null);
  const [name, setName] = useState(patientName);
  const [agree, setAgree] = useState(false);
  const [hasInk, setHasInk] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const t = plan.estimate.totals;

  function submit() {
    const signature = pad.current?.toDataURL();
    if (!signature) return setError("Please sign in the box.");
    start(async () => {
      const r = await acceptPlan({ planId: plan.id, signedName: name, signature });
      if (r.ok) onClose();
      else setError(r.error);
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-auto bg-black/40 p-6 pt-16" onMouseDown={onClose}>
      <div className="card w-full max-w-lg p-5 shadow-xl" onMouseDown={(e) => e.stopPropagation()}>
        <h2 className="text-[16px] font-semibold">Accept treatment plan</h2>
        <p className="text-[13px] text-muted">{plan.name} · {plan.estimate.lines.length} procedure{plan.estimate.lines.length === 1 ? "" : "s"}</p>

        <div className="mt-4 grid grid-cols-3 gap-2 rounded-md bg-bg p-3 text-center text-[13px]">
          <div><div className="text-[11px] text-muted">Total fees</div><div className="font-medium tabular-nums">{money(t.feeCents)}</div></div>
          <div><div className="text-[11px] text-muted">Insurance est.</div><div className="font-medium tabular-nums">{money(t.insuranceCents)}</div></div>
          <div><div className="text-[11px] text-accent">Your estimated portion</div><div className="text-[17px] font-semibold tabular-nums">{money(t.patientCents)}</div></div>
        </div>

        <p className="mt-3 text-[12px] text-muted">{ESTIMATE_DISCLAIMER}</p>

        <label className="mt-3 flex items-start gap-2 text-[13px]">
          <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} className="mt-0.5" />
          I have reviewed this treatment plan, had the chance to ask questions, and agree to proceed.
        </label>

        <div className="mt-3">
          <SignaturePad ref={pad} onChange={setHasInk} />
          <div className="mt-1 flex justify-end">
            <button className="text-xs text-muted underline" onClick={() => pad.current?.clear()}>Clear</button>
          </div>
        </div>
        <div className="mt-1">
          <label className="label" htmlFor="signer">Signer&apos;s name (patient or guardian)</label>
          <input id="signer" className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>

        {error && <p className="mt-3 text-[13px] text-danger">{error}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={!agree || !hasInk || name.trim().length < 2 || pending} onClick={submit}>
            {pending ? "Saving…" : "Accept and sign"}
          </button>
        </div>
      </div>
    </div>
  );
}
