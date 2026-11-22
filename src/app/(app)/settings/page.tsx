import { Suspense } from "react";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { getContext } from "@/lib/session";
import { listProviders } from "@/server/queries";
import { PracticeForm, ProviderRow } from "./settings-forms";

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
            <ProviderRow key={pr.id} provider={{ id: pr.id, firstName: pr.firstName, lastName: pr.lastName, abbr: pr.abbr, npi: pr.npi, kind: pr.kind, color: pr.color }} />
          ))}
        </div>
      </section>
    </div>
  );
}
