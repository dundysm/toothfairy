import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { createPatient } from "@/app/actions";
import { PatientForm } from "@/components/patient-form";
import { getContext } from "@/lib/session";
import { getPatient, listProviders } from "@/server/queries";
import { NoAccess } from "@/components/no-access";

export const metadata: Metadata = { title: "New patient" };

export default function NewPatientPage({ searchParams }: PageProps<"/patients/new">) {
  return (
    <div className="p-6">
      <Link href="/patients" className="text-xs text-muted hover:underline">← Patients</Link>
      <h1 className="mt-1 mb-4 text-[17px] font-semibold tracking-tight">New patient</h1>
      <Suspense fallback={<div className="text-muted">Loading…</div>}>
        <NewPatient searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function NewPatient({ searchParams }: { searchParams: PageProps<"/patients/new">["searchParams"] }) {
  const sp = await searchParams;
  const ctx = await getContext();
  if (!ctx.can("patients.edit")) return <NoAccess role={ctx.user.role} what="adding patients" />;
  const providers = await listProviders(ctx);
  const gid = Number(sp.guarantor);
  const g = Number.isInteger(gid) && gid > 0 ? await getPatient(ctx, gid) : null;
  return (
    <PatientForm
      action={createPatient}
      providers={providers.map((p) => ({ id: p.id, label: `${p.abbr} · ${p.firstName} ${p.lastName}` }))}
      patient={g ? { lastName: g.lastName, phone: g.phone, address1: g.address1, city: g.city, state: g.state, zip: g.zip, primaryProviderId: g.primaryProviderId } : undefined}
      guarantor={g ? { id: g.guarantorId ?? g.id, name: `${g.firstName} ${g.lastName}` } : null}
      submitLabel="Create patient"
    />
  );
}
