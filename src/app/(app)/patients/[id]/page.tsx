import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { updatePatient } from "@/app/actions";
import { PatientForm } from "@/components/patient-form";
import { audit, getContext } from "@/lib/session";
import { NoAccess } from "@/components/no-access";
import { addDays, ageFrom, formatDate, localISODate, minToLabel } from "@/lib/dates";
import { money } from "@/lib/money";
import { APPT_STATUS } from "@/lib/status";
import {
  getChart,
  getFamily,
  getFamilyLedger,
  getPatient,
  getPatientAppointments,
  listCodesWithFees,
  listProviders,
} from "@/server/queries";
import { ChartTab } from "./chart-tab";
import { LedgerTab } from "./ledger-tab";
import { PlansTab } from "./plans-tab";
import { InsurancePanel } from "./insurance-panel";
import { ClaimsTab } from "./claims-tab";
import { getUnbilled, listClaims } from "@/server/claims";
import { guarantorStatements, pendingInsuranceByGuarantor } from "@/server/billing";
import { findSuppression } from "@/db/email";
import { SUPPRESSION_LABEL } from "@/lib/email";
import { deliveryBlockers } from "@/db/estatements";
import { openChargesByPatient } from "@/lib/allocate";
import { listNotes, listPerioExams, listTemplates, proceduresOn } from "@/server/clinical";
import { PerioTab } from "./perio-tab";
import { NotesTab } from "./notes-tab";
import { getCoverage, getCoverageInputs, getPlans, listFeeSchedules, listInsurancePlans } from "@/server/plans";
import { listRecallTypes, listReminderRules, patientCommunications, patientRecalls } from "@/server/recall";
import { isDevOutbox } from "@/jobs/transport";
import { daysUntil } from "@/lib/recall";
import { RecallPanel } from "./recall-panel";
import { patientImaging } from "@/server/imaging";
import { ImagingTab } from "./imaging-tab";
import { lastMedicalHistory, patientForms } from "@/server/forms";
import { FormsTab } from "./forms-tab";
import { LabTab } from "./lab-tab";
import { RxTab } from "./rx-tab";
import { ReferralsTab } from "./referrals-tab";
import { DocumentsPanel } from "@/components/documents-panel";
import { listDocuments } from "@/db/doc-store";
import { toDocView } from "@/server/documents";
import { listContacts, referralInfo, referralRows } from "@/db/referrals";
import { listRxTemplates, patientRx } from "@/db/rx";
import { closedDates, labCaseRows, listLabs } from "@/db/lab";
import { activePlanSummaries } from "@/db/payment-plans";
import { getAccount } from "@/db/collections";
import { STAGE_LABEL } from "@/lib/collections";

const TABS = [
  { key: "chart", label: "Chart" },
  { key: "perio", label: "Perio" },
  { key: "imaging", label: "Imaging" },
  { key: "notes", label: "Clinical notes" },
  { key: "plans", label: "Treatment plans" },
  { key: "rx", label: "Prescriptions" },
  { key: "lab", label: "Lab cases" },
  { key: "ledger", label: "Ledger" },
  { key: "claims", label: "Claims" },
  { key: "appointments", label: "Appointments & recall" },
  { key: "family", label: "Family & insurance" },
  { key: "referrals", label: "Referrals" },
  { key: "forms", label: "Forms" },
  { key: "docs", label: "Documents" },
  { key: "info", label: "Patient info" },
] as const;

type Props = PageProps<"/patients/[id]">;

export default function PatientPage({ params, searchParams }: Props) {
  return (
    <Suspense fallback={<div className="p-6 text-muted">Loading patient…</div>}>
      <PatientView params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function PatientView({ params, searchParams }: Pick<Props, "params" | "searchParams">) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const patientId = Number(id);
  if (!Number.isInteger(patientId) || patientId <= 0) notFound();
  const ctx = await getContext();
  if (!ctx.can("patients.view")) return <NoAccess role={ctx.user.role} what="patients" />;
  const patient = await getPatient(ctx, patientId);
  if (!patient) notFound();

  const tab = TABS.some((t) => t.key === sp.tab) ? (sp.tab as (typeof TABS)[number]["key"]) : "chart";
  const guarantorId = patient.guarantorId ?? patient.id;
  const family = await getFamily(ctx, guarantorId);
  const guarantor = family.find((f) => f.id === guarantorId) ?? patient;
  const ledger = await getFamilyLedger(ctx, guarantorId);
  const planSum = (await activePlanSummaries(ctx.db, ctx.practiceId, ctx.today, [guarantorId])).get(guarantorId) ?? null;
  const collection = await getAccount(ctx.db, ctx.practiceId, guarantorId);
  const inCollections = collection && collection.stage !== "closed" ? collection : null;
  const providers = await listProviders(ctx);
  const insurance = await getCoverage(ctx, patient.id);
  const age = ageFrom(patient.birthDate, ctx.today);
  const provider = providers.find((p) => p.id === patient.primaryProviderId);
  const recalls = await patientRecalls(ctx, patient.id);
  const nextRecall = recalls.filter((r) => r.active && r.remind).sort((a, b) => a.due.localeCompare(b.due))[0];
  const medHx = await lastMedicalHistory(ctx, patient.id);
  const medHxStale = !medHx || localISODate(medHx.at, ctx.practice.timezone) < addDays(ctx.today, -365);
  // HIPAA access log: who opened which record, and which part
  await audit(ctx, "view", "patient", patient.id, { tab });
  const canEditPatients = ctx.can("patients.edit");

  return (
    <div className="flex flex-col">
      {/* header */}
      <header className="border-b border-line bg-panel px-6 pt-4">
        <Link href="/patients" className="text-xs text-muted hover:underline">← Patients</Link>
        <div className="mt-1 flex flex-wrap items-start gap-x-8 gap-y-2">
          <div>
            <h1 className="text-[20px] font-semibold tracking-tight">
              {patient.firstName} {patient.lastName}
              {patient.preferredName && <span className="ml-2 text-[15px] font-normal text-muted">“{patient.preferredName}”</span>}
            </h1>
            <div className="text-[13px] text-muted">
              Chart #{patient.chartNo} · {formatDate(patient.birthDate)}{age !== null && ` (${age})`} · {patient.sex} · {patient.phone ?? "no phone"}
            </div>
          </div>
          <dl className="grid grid-cols-[auto_auto] gap-x-3 gap-y-0.5 text-[13px]">
            <dt className="text-muted">Provider</dt>
            <dd>{provider ? `${provider.firstName} ${provider.lastName}` : "—"}</dd>
            <dt className="text-muted">Guarantor</dt>
            <dd>{guarantor.id === patient.id ? "Self" : <Link className="hover:underline" href={`/patients/${guarantor.id}`}>{guarantor.firstName} {guarantor.lastName}</Link>}</dd>
            <dt className="text-muted">Recall</dt>
            <dd>
              {nextRecall ? (
                <Link href={`/patients/${patient.id}?tab=appointments`} className={`hover:underline ${daysUntil(ctx.today, nextRecall.due) < 0 ? "font-medium text-danger" : ""}`}>
                  {nextRecall.typeName} {daysUntil(ctx.today, nextRecall.due) < 0 ? "overdue since" : "due"} {formatDate(nextRecall.due)}
                  {nextRecall.bookedDate ? " · booked" : ""}
                </Link>
              ) : (
                "—"
              )}
            </dd>
          </dl>
          <dl className="grid grid-cols-[auto_auto] gap-x-3 gap-y-0.5 text-[13px]">
            <dt className="text-muted">Insurance</dt>
            <dd>{insurance[0] ? `${insurance[0].carrier}${insurance.length > 1 ? " + secondary" : ""}` : "None (self-pay)"}</dd>
            <dt className="text-muted">Medical history</dt>
            <dd>
              <Link href={`/patients/${patient.id}?tab=forms`} className={`hover:underline ${medHxStale ? "font-medium text-warn" : ""}`}>
                {medHx ? `${medHx.at.toLocaleDateString("en-US", { timeZone: ctx.practice.timezone, month: "short", year: "numeric" })}${medHxStale ? " — update due" : ""}${medHx.reviewedAt ? "" : " · not reviewed"}` : "None on file"}
              </Link>
            </dd>
            <dt className="text-muted">Family balance</dt>
            <dd className={`font-semibold ${ledger.aging.balance > 0 ? "text-ink" : "text-accent"}`}>{money(ledger.aging.balance)}</dd>
          </dl>
          <div className="ml-auto flex gap-2">
            {ctx.can("schedule.edit") && <Link className="btn btn-sm" href={`/schedule?book=${patient.id}${nextRecall && !nextRecall.bookedId ? `&recall=${nextRecall.recallTypeId}` : ""}`}>Book</Link>}
            {ctx.can("schedule.edit") && <Link className="btn btn-sm" href={`/schedule?find=1&book=${patient.id}`}>Find a time</Link>}
            {ctx.can("messages.send") && <Link className="btn btn-sm" href={`/messages?patient=${patient.id}`}>Text</Link>}
            {canEditPatients && <Link className="btn btn-sm" href={`/patients/new?guarantor=${guarantorId}`}>+ Family member</Link>}
          </div>
        </div>
        {(patient.medicalAlerts || patient.allergies || planSum || inCollections) && (
          <div className="mt-3 flex flex-wrap gap-2">
            {patient.medicalAlerts && <span className="rounded-md bg-danger-soft px-2.5 py-1 text-xs font-semibold text-danger">⚕ {patient.medicalAlerts}</span>}
            {patient.allergies && <span className="rounded-md bg-warn-soft px-2.5 py-1 text-xs font-semibold text-warn">Allergy: {patient.allergies}</span>}
            {planSum && ctx.can("ledger.view") && (
              <Link href={`/billing/plans/${planSum.plan.id}`} className={`rounded-md px-2.5 py-1 text-xs font-semibold ${planSum.state.late ? "bg-danger-soft text-danger" : planSum.state.pastDueCents > 0 ? "bg-warn-soft text-warn" : "bg-accent-soft text-accent"}`}>
                Payment plan · {money(planSum.plan.installmentCents)} {planSum.plan.frequency === "monthly" ? "a month" : planSum.plan.frequency === "weekly" ? "a week" : "every 2 weeks"}{planSum.state.pastDueCents > 0 ? ` · ${money(planSum.state.pastDueCents)} behind` : ""}
              </Link>
            )}
            {inCollections && ctx.can("ledger.view") && (
              <Link href={`/billing/collections/${guarantorId}`} className="rounded-md bg-danger-soft px-2.5 py-1 text-xs font-semibold text-danger">
                {inCollections.stage === "agency" ? `Account at collection agency (${inCollections.agencyName})` : `Collections: ${STAGE_LABEL[inCollections.stage]}`}
              </Link>
            )}
          </div>
        )}
        <nav className="mt-3 -mb-px flex gap-1 overflow-x-auto">
          {TABS.map((t) => (
            <Link
              key={t.key}
              href={`/patients/${patient.id}?tab=${t.key}`}
              className={`shrink-0 border-b-2 px-3 py-2 text-[13px] font-medium whitespace-nowrap ${tab === t.key ? "border-accent text-accent" : "border-transparent text-muted hover:text-ink"}`}
            >
              {t.label}
            </Link>
          ))}
        </nav>
      </header>

      <div className="p-6">
        {tab === "chart" && !ctx.can("chart.view") && <NoAccess role={ctx.user.role} what="the clinical chart" />}
        {tab === "chart" && ctx.can("chart.view") && (
          <ChartTab
            canEdit={ctx.can("chart.edit")}
            key={patient.id}
            patientId={patient.id}
            entries={await getChart(ctx, patient.id)}
            codes={await listCodesWithFees(ctx)}
            providers={providers.map((p) => ({ id: p.id, abbr: p.abbr, name: `${p.firstName} ${p.lastName}` }))}
            defaultProviderId={patient.primaryProviderId}
            openPlans={(await getPlans(ctx, patient.id)).filter((p) => p.status === "proposed").map((p) => ({ id: p.id, name: p.name }))}
            showPrimary={age !== null && age < 12}
          />
        )}

        {tab === "imaging" && ctx.can("chart.view") && <ImagingTab key={patient.id} patientId={patient.id} data={await patientImaging(ctx, patient.id)} canEdit={ctx.can("chart.edit")} today={ctx.today} />}
        {(tab === "perio" || tab === "notes" || tab === "imaging") && !ctx.can("chart.view") && <NoAccess role={ctx.user.role} what="the clinical record" />}
        {tab === "perio" && ctx.can("chart.view") && (
          <PerioTab
            key={patient.id}
            patientId={patient.id}
            exams={(await listPerioExams(ctx, patient.id)).map(({ exam: e, provider, finalizedByName }) => ({
              id: e.id,
              examDate: e.examDate,
              providerId: e.providerId,
              provider,
              teeth: e.teeth,
              notes: e.notes,
              stage: e.stage,
              grade: e.grade,
              finalizedAt: e.finalizedAt?.toISOString() ?? null,
              finalizedByName,
            }))}
            providers={providers.map((p) => ({ id: p.id, abbr: p.abbr, name: `${p.firstName} ${p.lastName}` }))}
            canEdit={ctx.can("chart.edit")}
            today={ctx.today}
          />
        )}
        {tab === "notes" && ctx.can("chart.view") && (
          <NotesTab
            key={patient.id}
            patientId={patient.id}
            notes={(await listNotes(ctx, patient.id)).map((r) => {
              const row = (x: typeof r) => ({
                id: x.note.id,
                parentId: x.note.parentId,
                noteDate: x.note.noteDate,
                providerId: x.note.providerId,
                provider: x.provider,
                body: x.note.body,
                status: x.note.status,
                authorId: x.note.authorId,
                authorName: x.authorName,
                signedName: x.note.signedName,
                signedAt: x.note.signedAt?.toISOString() ?? null,
              });
              return { ...row(r), addenda: r.addenda.map((a) => row({ ...a, addenda: [] })) };
            })}
            templates={(await listTemplates(ctx)).map((t) => ({ id: t.id, name: t.name, category: t.category, body: t.body }))}
            providers={providers.map((p) => ({ id: p.id, abbr: p.abbr, name: `${p.firstName} ${p.lastName}` }))}
            proceduresToday={await proceduresOn(ctx, patient.id, ctx.today)}
            today={ctx.today}
            me={{ id: ctx.user.id, providerId: ctx.user.providerId }}
            defaultProviderId={patient.primaryProviderId}
            canWrite={ctx.can("chart.edit")}
            canSign={ctx.can("notes.sign")}
            canManageTemplates={ctx.can("templates.manage")}
          />
        )}

        {tab === "plans" && !ctx.can("chart.view") && <NoAccess role={ctx.user.role} what="treatment plans" />}
        {tab === "plans" && ctx.can("chart.view") && (
          <PlansTab
            key={patient.id}
            patientId={patient.id}
            patientName={`${patient.firstName} ${patient.lastName}`}
            plans={await getPlans(ctx, patient.id)}
            benefits={(await getCoverageInputs(ctx, patient.id)).summaries}
            canEdit={ctx.can("plans.edit")}
            canPreauth={ctx.can("claims.manage")}
          />
        )}

        {tab === "ledger" && !ctx.can("ledger.view") && <NoAccess role={ctx.user.role} what="the ledger" />}
        {tab === "ledger" && ctx.can("ledger.view") && (
          <LedgerTab
            canPost={ctx.can("ledger.post")}
            canReverse={ctx.can("ledger.reverse")}
            key={patient.id}
            patientId={patient.id}
            guarantorId={guarantorId}
            family={family.map((f) => ({
              id: f.id,
              name: `${f.firstName} ${f.lastName}`,
              balanceCents: ledger.entries.filter((e) => e.patientId === f.id).reduce((a, e) => a + e.amountCents, 0),
            }))}
            members={openChargesByPatient(ledger.entries)}
            entries={ledger.entries}
            aging={ledger.aging}
            pendingInsuranceCents={(await pendingInsuranceByGuarantor(ctx, [guarantorId])).get(guarantorId) ?? 0}
            statements={await guarantorStatements(ctx, guarantorId)}
            {...await (async () => {
              const b = await deliveryBlockers(ctx.db, ctx.practiceId, guarantor);
              return { emailBlock: b.email, textBlock: b.text };
            })()}
            closedThrough={ctx.practice.closedThrough}
            today={ctx.today}
            guarantorName={`${guarantor.firstName} ${guarantor.lastName}`}
            plan={planSum ? { id: planSum.plan.id, installmentCents: planSum.plan.installmentCents, frequency: planSum.plan.frequency, signed: !!planSum.plan.signedAt, state: planSum.state } : null}
            collection={inCollections ? { stage: inCollections.stage, agencyName: inCollections.agencyName, nextActionOn: inCollections.nextActionOn } : null}
          />
        )}

        {tab === "claims" && !ctx.can("ledger.view") && <NoAccess role={ctx.user.role} what="claims" />}
        {tab === "claims" && ctx.can("ledger.view") && (
          <ClaimsTab
            key={patient.id}
            patientId={patient.id}
            unbilled={await getUnbilled(ctx, patient.id)}
            claims={await listClaims(ctx, { patientId: patient.id })}
            canManage={ctx.can("claims.manage")}
            hasCoverage={insurance.some((c) => c.ordinal === 1)}
          />
        )}

        {tab === "appointments" && (
          <div className="flex flex-col gap-4">
            <RecallPanel
              key={patient.id}
              patient={{ id: patient.id, name: `${patient.firstName} ${patient.lastName}`, firstName: patient.preferredName ?? patient.firstName, phone: patient.phone ?? guarantor.phone, email: patient.email ?? guarantor.email, textOk: patient.textOk, emailOk: patient.emailOk }}
              recalls={recalls}
              types={(await listRecallTypes(ctx)).map((t) => ({ id: t.id, name: t.name }))}
              comms={(await patientCommunications(ctx, patient.id)).map((c) => ({ ...c, createdAt: c.createdAt.toISOString(), respondedAt: c.respondedAt?.toISOString() ?? null }))}
              templates={(await listReminderRules(ctx)).filter((r) => r.kind === "recall").map((r) => ({ id: r.id, name: r.name, smsBody: r.smsBody, emailSubject: r.emailSubject, emailBody: r.emailBody, leadDays: r.leadDays }))}
              practice={{ name: ctx.practice.name, phone: ctx.practice.phone ?? "the office", timezone: ctx.practice.timezone }}
              today={ctx.today}
              devOutbox={isDevOutbox()}
              canEdit={ctx.can("patients.edit")}
              canContact={ctx.can("schedule.edit")}
            />
            <AppointmentsTab ctx={ctx} patientId={patient.id} />
          </div>
        )}

        {tab === "family" && (
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-[2fr_3fr]">
            <div className="card h-fit overflow-hidden">
              <div className="flex items-center border-b border-line px-4 py-2.5">
                <h2 className="text-[13px] font-semibold">Family</h2>
                {canEditPatients && <Link className="btn btn-sm ml-auto" href={`/patients/new?guarantor=${guarantorId}`}>+ Add member</Link>}
              </div>
              <table className="table">
                <tbody>
                  {family.map((f) => (
                    <tr key={f.id} className={f.id === patient.id ? "bg-accent-soft/50" : ""}>
                      <td><Link href={`/patients/${f.id}`} className="font-medium hover:underline">{f.firstName} {f.lastName}</Link></td>
                      <td>{formatDate(f.birthDate)}</td>
                      <td className="text-xs text-muted">{f.id === guarantorId ? "Guarantor" : "Dependent"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <InsurancePanel
              patientId={patient.id}
              family={family.map((f) => ({ id: f.id, name: `${f.firstName} ${f.lastName}` }))}
              coverage={insurance}
              benefits={(await getCoverageInputs(ctx, patient.id)).summaries}
              plans={await listInsurancePlans(ctx)}
              feeSchedules={await listFeeSchedules(ctx)}
              canEdit={ctx.can("insurance.edit")}
              year={Number(ctx.today.slice(0, 4))}
            />
          </div>
        )}

        {tab === "rx" && !ctx.can("chart.view") && <NoAccess role={ctx.user.role} what="prescriptions" />}
        {tab === "rx" && ctx.can("chart.view") && (
          <RxTab
            key={patient.id}
            patient={{ id: patient.id, name: `${patient.firstName} ${patient.lastName}`, allergies: patient.allergies, medicalAlerts: patient.medicalAlerts, age }}
            rows={await patientRx(ctx.db, ctx.practiceId, patient.id)}
            templates={(await listRxTemplates(ctx.db, ctx.practiceId)).filter((r) => r.active).map((r) => ({ id: r.id, category: r.category, drug: r.drug, strength: r.strength, form: r.form, quantity: r.quantity, sig: r.sig, refills: r.refills, schedule: r.schedule, dispenseAsWritten: r.dispenseAsWritten, note: r.note }))}
            prescribers={providers.filter((p) => p.kind === "dentist").map((p) => ({ id: p.id, name: `${p.firstName} ${p.lastName}`, hasDea: !!p.dea }))}
            defaultPrescriberId={providers.find((p) => p.id === ctx.user.providerId && p.kind === "dentist")?.id ?? (provider?.kind === "dentist" ? provider.id : null)}
            canWrite={ctx.can("rx.write")}
            canManageList={ctx.can("templates.manage")}
          />
        )}
        {tab === "lab" && !ctx.can("schedule.view") && <NoAccess role={ctx.user.role} what="lab cases" />}
        {tab === "lab" && ctx.can("schedule.view") && (
          <LabTab
            key={patient.id}
            patient={{ id: patient.id, name: `${patient.firstName} ${patient.lastName}` }}
            rows={await labCaseRows(ctx.db, ctx.practiceId, ctx.today, { patientId: patient.id })}
            labs={(await listLabs(ctx.db, ctx.practiceId)).map((l) => ({ id: l.id, name: l.name, turnaroundDays: l.turnaroundDays, turnarounds: l.turnarounds, active: l.active }))}
            dentists={providers.filter((p) => p.kind === "dentist").map((p) => ({ id: p.id, name: `${p.firstName} ${p.lastName}` }))}
            defaultProviderId={ctx.user.providerId ?? patient.primaryProviderId}
            closed={await closedDates(ctx.db, ctx.practiceId)}
            today={ctx.today}
            canEdit={ctx.can("schedule.edit")}
          />
        )}

        {tab === "referrals" && (
          <ReferralsTab
            key={patient.id}
            patient={{ id: patient.id, name: `${patient.firstName} ${patient.lastName}` }}
            info={await referralInfo(ctx.db, ctx.practiceId, patient.id)}
            rows={await referralRows(ctx.db, ctx.practiceId, ctx.today, { patientId: patient.id })}
            contacts={(await listContacts(ctx.db, ctx.practiceId)).map((c) => ({ id: c.id, name: c.name, practiceName: c.practiceName, specialty: c.specialty, active: c.active }))}
            dentists={providers.filter((p) => p.kind === "dentist").map((p) => ({ id: p.id, name: `${p.firstName} ${p.lastName}` }))}
            defaultProviderId={providers.find((p) => p.id === ctx.user.providerId && p.kind === "dentist")?.id ?? (provider?.kind === "dentist" ? provider.id : null)}
            today={ctx.today}
            canEdit={canEditPatients}
            reports={(await listDocuments(ctx.db, ctx.practiceId, { patientId: patient.id })).reduce<Record<number, { id: number; title: string }[]>>((m, d) => (d.referralId ? { ...m, [d.referralId]: [...(m[d.referralId] ?? []), { id: d.id, title: d.title }] } : m), {})}
          />
        )}

        {tab === "docs" && (
          <DocumentsPanel
            key={patient.id}
            patientId={patient.id}
            docs={(await listDocuments(ctx.db, ctx.practiceId, { patientId: patient.id, includeArchived: true })).map(toDocView)}
            today={ctx.today}
            canEdit={canEditPatients}
            claims={(await listClaims(ctx, { patientId: patient.id })).map((c) => ({ id: c.id, label: `${c.kind === "predetermination" ? "Pre-auth" : "Claim"} #${c.id} · ${c.status}` }))}
            referrals={(await referralRows(ctx.db, ctx.practiceId, ctx.today, { patientId: patient.id })).map((r) => ({ id: r.id, label: `${r.contactName}: ${r.reason.slice(0, 40)}` }))}
            showArchivedToggle
          />
        )}

        {tab === "forms" && (
          <FormsTab
            key={patient.id}
            patientId={patient.id}
            data={await patientForms(ctx, patient.id)}
            canEdit={ctx.can("patients.edit")}
            contact={{ textOk: patient.textOk, phone: patient.phone, email: patient.email && patient.emailOk ? patient.email : null, hasDob: !!patient.birthDate }}
            timezone={ctx.practice.timezone}
          />
        )}

        {tab === "info" && (
          <PatientForm
            action={updatePatient}
            providers={providers.map((p) => ({ id: p.id, label: `${p.abbr} · ${p.firstName} ${p.lastName}` }))}
            patient={patient}
            emailBlocked={await emailBlockNote(ctx, patient.email)}
            submitLabel="Save changes"
            readOnly={!canEditPatients}
          />
        )}
      </div>
    </div>
  );
}

/** "This address unsubscribed on …" for Patient info, so staff know why ticking Email OK won't be enough. */
async function emailBlockNote(ctx: Awaited<ReturnType<typeof getContext>>, email: string | null) {
  const sup = email ? await findSuppression(ctx.db, ctx.practiceId, email) : null;
  if (!sup) return null;
  const on = sup.createdAt.toLocaleDateString("en-US", { timeZone: ctx.practice.timezone, month: "short", day: "numeric", year: "numeric" });
  return `${sup.email} ${SUPPRESSION_LABEL[sup.reason]} on ${on}, so nothing is emailed to it. If the patient asks for email again (or the address was wrong and is now fixed), remove it from the blocked list in Practice settings → Email.`;
}

async function AppointmentsTab({ ctx, patientId }: { ctx: Awaited<ReturnType<typeof getContext>>; patientId: number }) {
  const appts = await getPatientAppointments(ctx, patientId);
  return (
    <div className="card overflow-hidden">
      <table className="table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Time</th>
            <th>Chair</th>
            <th>Provider</th>
            <th>Reason</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {appts.map((a) => (
            <tr key={a.id} className={a.date >= ctx.today ? "" : "text-muted"}>
              <td><Link href={`/schedule?date=${a.date}`} className="hover:underline">{formatDate(a.date)}</Link></td>
              <td>{minToLabel(a.startMin)} · {a.durationMin}m</td>
              <td>{a.operatory}</td>
              <td>{a.providerAbbr}</td>
              <td>{a.reason ?? "—"}</td>
              <td><span className={`chip ${APPT_STATUS[a.status].cls}`}>{APPT_STATUS[a.status].label}</span></td>
            </tr>
          ))}
          {!appts.length && <tr><td colSpan={6} className="py-6 text-center text-muted">No appointments.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}
