import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { PrintButton } from "@/components/print-button";
import { ESTIMATE_DISCLAIMER } from "@/lib/estimate";
import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";
import { audit, getContext } from "@/lib/session";
import { getCoverageInputs, getPlans } from "@/server/plans";
import { getLocation, getPatient } from "@/server/queries";

export const metadata: Metadata = { title: "Treatment plan" };

type Props = PageProps<"/patients/[id]/plans/[planId]">;

export default function PresentPlanPage({ params }: Props) {
  return (
    <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
      <Present params={params} />
    </Suspense>
  );
}

async function Present({ params }: Pick<Props, "params">) {
  const { id, planId } = await params;
  const ctx = await getContext();
  if (!ctx.can("chart.view")) return <NoAccess role={ctx.user.role} what="treatment plans" />;
  const patient = await getPatient(ctx, Number(id));
  if (!patient) notFound();
  const plan = (await getPlans(ctx, patient.id)).find((p) => p.id === Number(planId));
  if (!plan) notFound();
  const loc = await getLocation(ctx);
  const { summaries } = await getCoverageInputs(ctx, patient.id);
  await audit(ctx, "present", "treatment_plan", plan.id, { patientId: patient.id });

  const est = new Map(plan.estimate.lines.map((l) => [l.id, l]));
  // a signed plan shows everything the patient agreed to (done items marked); otherwise just open work
  const signed = (plan.status === "accepted" || plan.status === "completed") && !!plan.acceptedEstimate;
  const open = signed ? plan.lines : plan.lines.filter((l) => l.status === "planned");
  const phases = [...new Set(open.map((l) => l.phase))].sort((a, b) => a - b);
  const t = plan.estimate.totals;

  return (
    <div className="mx-auto max-w-3xl p-6 print:max-w-none print:p-0">
      <div className="mb-4 flex items-center gap-2 print:hidden">
        <Link href={`/patients/${patient.id}?tab=plans`} className="text-xs text-muted hover:underline">← Back to plans</Link>
        <div className="ml-auto"><PrintButton /></div>
      </div>

      <article className="card p-8 print:border-0 print:p-0 print:shadow-none">
        <header className="flex items-start justify-between border-b border-line pb-4">
          <div>
            <div className="text-[17px] font-semibold">{ctx.practice.name}</div>
            <div className="text-[12px] text-muted">{loc.address} · {loc.phone}</div>
          </div>
          <div className="text-right">
            <div className="text-[17px] font-semibold">Treatment plan</div>
            <div className="text-[12px] text-muted">{formatDate(ctx.today)}</div>
          </div>
        </header>

        <section className="mt-4 grid grid-cols-2 gap-4 text-[13px]">
          <div>
            <div className="text-[11px] text-muted uppercase">Patient</div>
            <div className="font-medium">{patient.firstName} {patient.lastName}</div>
            <div className="text-muted">DOB {formatDate(patient.birthDate)} · Chart #{patient.chartNo}</div>
          </div>
          <div>
            <div className="text-[11px] text-muted uppercase">Insurance</div>
            {summaries.length ? (
              summaries.map((b) => (
                <div key={b.ordinal}>
                  {b.ordinal === 1 ? "Primary" : "Secondary"}: {b.label}
                  {b.remainingCents != null && <span className="text-muted"> · {money(b.remainingCents)} left this year</span>}
                </div>
              ))
            ) : (
              <div className="text-muted">None on file</div>
            )}
          </div>
        </section>

        <h1 className="mt-6 text-[15px] font-semibold">{plan.name}</h1>
        {plan.notes && <p className="mt-1 text-[13px]">{plan.notes}</p>}

        <table className="table mt-3">
          <thead>
            <tr>
              <th>Tooth</th>
              <th>Procedure</th>
              <th className="text-right">Fee</th>
              <th className="text-right">Insurance est.</th>
              <th className="text-right">Your portion</th>
            </tr>
          </thead>
          {phases.map((ph) => (
            <tbody key={ph}>
              {phases.length > 1 && (
                <tr>
                  <td colSpan={5} className="bg-bg text-xs font-semibold tracking-wide text-muted uppercase print:bg-transparent">Phase {ph}</td>
                </tr>
              )}
              {open
                .filter((l) => l.phase === ph)
                .map((l) => {
                  const e = est.get(l.id);
                  return (
                    <tr key={l.id}>
                      <td className="font-mono">{[l.tooth ?? l.area, l.surfaces].filter(Boolean).join(" ")}</td>
                      <td>
                        {l.description} <span className="font-mono text-[11px] text-muted">{l.code}</span>
                      </td>
                      <td className="text-right tabular-nums">{money(l.feeCents)}</td>
                      {l.status === "completed" ? (
                        <td colSpan={2} className="text-right text-xs text-muted">Completed {formatDate(l.completedOn)}</td>
                      ) : (
                        <>
                          <td className="text-right tabular-nums">{e ? money(e.insuranceCents) : ""}</td>
                          <td className="text-right font-medium tabular-nums">{e ? money(e.patientCents) : ""}</td>
                        </>
                      )}
                    </tr>
                  );
                })}
            </tbody>
          ))}
          <tfoot>
            <tr className="font-semibold">
              <td colSpan={2} className="text-right">{signed ? "Remaining work" : "Total"}</td>
              <td className="text-right tabular-nums">{money(t.feeCents)}</td>
              <td className="text-right tabular-nums">{money(t.insuranceCents)}</td>
              <td className="text-right text-[15px] tabular-nums">{money(t.patientCents)}</td>
            </tr>
            {signed && plan.acceptedEstimate && (
              <tr>
                <td colSpan={5} className="text-right text-xs text-muted">
                  Estimate at signing{plan.decidedOn ? ` (${formatDate(plan.decidedOn)})` : ""}: fees {money(plan.acceptedEstimate.feeCents)} · insurance {money(plan.acceptedEstimate.insuranceCents)} · your portion{" "}
                  <strong className="text-ink">{money(plan.acceptedEstimate.patientCents)}</strong>
                </td>
              </tr>
            )}
            {t.writeoffCents > 0 && (
              <tr>
                <td colSpan={5} className="text-right text-xs text-muted">Includes in-network savings of {money(t.writeoffCents)}</td>
              </tr>
            )}
          </tfoot>
        </table>
        {!open.length && <p className="mt-3 text-[13px] text-muted">No open procedures on this plan.</p>}

        <p className="mt-4 text-[11px] leading-relaxed text-muted">{ESTIMATE_DISCLAIMER}</p>

        <section className="mt-8 grid grid-cols-2 gap-8 text-[13px]">
          <div>
            {plan.status === "accepted" && plan.signature ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={plan.signature} alt={`Signature of ${plan.signedName}`} className="h-16" />
            ) : (
              <div className="h-16" />
            )}
            <div className="border-t border-ink pt-1">
              {plan.signedName ? `${plan.signedName}` : "Patient / guardian signature"}
            </div>
          </div>
          <div>
            <div className="flex h-16 items-end pb-1">{plan.decidedAt && plan.status === "accepted" ? formatDate(plan.decidedOn) : ""}</div>
            <div className="border-t border-ink pt-1">Date</div>
          </div>
        </section>
      </article>
    </div>
  );
}
