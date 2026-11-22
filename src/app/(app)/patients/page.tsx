import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { getContext } from "@/lib/session";
import { ageFrom, formatDate } from "@/lib/dates";
import { searchPatients } from "@/server/queries";
import { NoAccess } from "@/components/no-access";

export const metadata: Metadata = { title: "Patients" };

export default function PatientsPage({ searchParams }: PageProps<"/patients">) {
  return (
    <div className="p-6">
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-[17px] font-semibold tracking-tight">Patients</h1>
        <Link href="/patients/new" className="btn btn-primary">+ New patient</Link>
      </div>
      <Suspense fallback={<div className="text-muted">Loading…</div>}>
        <PatientList searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function PatientList({ searchParams }: { searchParams: PageProps<"/patients">["searchParams"] }) {
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q : "";
  const ctx = await getContext();
  if (!ctx.can("patients.view")) return <NoAccess role={ctx.user.role} what="patients" />;
  const rows = await searchPatients(ctx, q, 200);
  return (
    <>
      <form className="mb-4 flex max-w-xl gap-2" action="/patients">
        <input name="q" defaultValue={q} className="input" placeholder="Search name, phone, chart #, or DOB (YYYY-MM-DD)" autoFocus />
        <button className="btn">Search</button>
      </form>
      <div className="card overflow-hidden">
        <table className="table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Chart #</th>
              <th>DOB</th>
              <th>Phone</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.id} className="hover:bg-bg">
                <td>
                  <Link href={`/patients/${p.id}`} className="font-medium hover:underline">
                    {p.lastName}, {p.firstName}
                    {p.preferredName ? ` “${p.preferredName}”` : ""}
                  </Link>
                  {p.guarantorId === p.id && <span className="chip ml-2 bg-slate-100 text-slate-600">Guarantor</span>}
                  {p.medicalAlerts && <span className="ml-2 text-danger" title={p.medicalAlerts}>⚕</span>}
                </td>
                <td className="font-mono text-xs">{p.chartNo}</td>
                <td>
                  {formatDate(p.birthDate)}
                  {p.birthDate && <span className="ml-1 text-muted">({ageFrom(p.birthDate, ctx.today)})</span>}
                </td>
                <td>{p.phone ?? "—"}</td>
                <td className="capitalize">{p.status}</td>
              </tr>
            ))}
            {!rows.length && (
              <tr>
                <td colSpan={5} className="py-8 text-center text-muted">No patients match “{q}”.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
