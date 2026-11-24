import { Suspense } from "react";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { getContext } from "@/lib/session";
import { listProviders } from "@/server/queries";
import { formatDate } from "@/lib/dates";
import { BooksForm, PracticeForm, ProviderRow, StatementSettingsForm } from "./settings-forms";
import { ImagingComputers } from "./imaging-computers";
import { BookingSettings } from "./booking-settings";
import { bookingSettings } from "@/server/booking";
import { FormsSettings } from "./forms-settings";
import { formTemplatesForSetup } from "@/server/forms";
import { listBridgeDevices } from "@/server/imaging";
import { publicBaseUrl } from "@/server/recall";
import { getTransport, smtpConfig } from "@/jobs/transport";
import { listSuppressions } from "@/db/email";
import { EmailSettings } from "./email-settings";
import { PaymentsSettings } from "./payments-settings";
import { getProcessor } from "@/jobs/payments";
import { TextingSettings } from "./texting-settings";
import { formatPhone } from "@/lib/texting";

export const metadata: Metadata = { title: "Practice settings" };

export default function SettingsPage() {
  return (
    <div className="p-6">
      <h1 className="mb-1 text-[17px] font-semibold tracking-tight">Practice settings</h1>
      <p className="mb-4 text-[13px] text-muted">Billing identity and provider IDs. These go on every insurance claim.</p>
      <Suspense fallback={<div className="text-muted">Loading…</div>}>
        <Settings />
      </Suspense>
    </div>
  );
}

async function Settings() {
  const ctx = await getContext();
  if (!ctx.can("practice.manage")) return <NoAccess role={ctx.user.role} what="practice settings" />;
  const providers = await listProviders(ctx);
  const p = ctx.practice;
  return (
    <div className="flex max-w-4xl flex-col gap-4">
      <PracticeForm
        practice={{ name: p.name, billingName: p.billingName, taxId: p.taxId, npi: p.npi, address1: p.address1, city: p.city, state: p.state, zip: p.zip, phone: p.phone, submitterId: p.submitterId }}
      />
      <section className="card overflow-hidden">
        <h2 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Providers</h2>
        <p className="px-4 pt-2 text-xs text-muted">Each treating dentist and hygienist needs their own (type 1) NPI on claims.</p>
        <div className="divide-y divide-line">
          {providers.map((pr) => (
            <ProviderRow key={pr.id} provider={{ id: pr.id, firstName: pr.firstName, lastName: pr.lastName, abbr: pr.abbr, npi: pr.npi, dea: pr.dea, license: pr.license, kind: pr.kind, color: pr.color }} />
          ))}
        </div>
      </section>
      <StatementSettingsForm message={p.statementMessage ?? ""} dueDays={p.statementDueDays} />
      <BookingSettings {...(await bookingSettings(ctx))} origin={await publicBaseUrl()} />
      <TextingSettings
        smsNumber={p.smsNumber ? formatPhone(p.smsNumber) : ""}
        afterHours={p.smsAfterHoursReply}
        quickReplies={p.smsQuickReplies}
        provider={getTransport("sms").name as "twilio" | "dev-outbox" | "none"}
        origin={await publicBaseUrl()}
      />
      <EmailSettings
        practiceName={p.name}
        fromName={p.emailFromName}
        fromAddress={p.emailFromAddress}
        replyTo={p.emailReplyTo}
        envFrom={smtpConfig()?.from ?? null}
        provider={{ kind: getTransport("email").name as "smtp" | "dev-outbox" | "none", host: smtpConfig()?.host ?? null }}
        eventsReady={!!process.env.EMAIL_WEBHOOK_SECRET}
        origin={await publicBaseUrl()}
        blocked={(await listSuppressions(ctx.db, ctx.practiceId)).map((b) => ({ ...b, at: b.createdAt.toISOString() }))}
      />
      <PaymentsSettings
        enabled={p.onlinePaymentsEnabled}
        accountId={p.paymentsAccountId}
        processor={await (async () => {
          const proc = getProcessor(await publicBaseUrl());
          return { name: proc.name, mode: proc.mode ?? null };
        })()}
        webhookReady={!!process.env.STRIPE_WEBHOOK_SECRET}
        origin={await publicBaseUrl()}
      />
      <FormsSettings
        templates={(await formTemplatesForSetup(ctx)).map((t) => ({ id: t.id, name: t.name, version: t.version, requiresSignature: t.requiresSignature, newPatient: t.newPatient, active: t.active, questions: t.fields.filter((f) => f.type !== "heading" && f.type !== "statement").length }))}
        withBooking={p.formsWithBooking}
      />
      <ImagingComputers
        devices={(await listBridgeDevices(ctx)).map((d) => ({ ...d, createdAt: d.createdAt.toISOString(), lastSeenAt: d.lastSeenAt?.toISOString() ?? null, revokedAt: d.revokedAt?.toISOString() ?? null }))}
        origin={await publicBaseUrl()}
      />
      <section className="card p-4">
        <h2 className="text-[13px] font-semibold">Closed days</h2>
        <p className="mt-0.5 text-xs text-muted">
          {p.closedThrough ? `The books are closed through ${formatDate(p.closedThrough)}. Nothing can be posted on or before that date.` : "No days have been closed. Billing staff close each day from the day sheet."}
        </p>
        {p.closedThrough && <BooksForm closedThrough={p.closedThrough} />}
      </section>
    </div>
  );
}
