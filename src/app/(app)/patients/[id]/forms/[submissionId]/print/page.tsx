import { Suspense } from "react";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { and, eq } from "drizzle-orm";
import { schema as s } from "@/db";
import { NoAccess } from "@/components/no-access";
import { PrintButton } from "@/components/print-button";
import { formatDate } from "@/lib/dates";
import { isInput } from "@/lib/forms";
import { audit, getContext } from "@/lib/session";

export const metadata: Metadata = { title: "Signed form" };

export default function PrintFormPage({ params }: PageProps<"/patients/[id]/forms/[submissionId]/print">) {
  return (
    <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
      <PrintForm params={params} />
    </Suspense>
  );
}

async function PrintForm({ params }: { params: PageProps<"/patients/[id]/forms/[submissionId]/print">["params"] }) {
  const { id, submissionId } = await params;
  const ctx = await getContext();
  if (!ctx.can("patients.view")) return <NoAccess role={ctx.user.role} what="patient forms" />;
  const [row] = await ctx.db
    .select({ sub: s.formSubmissions, patient: s.patients })
    .from(s.formSubmissions)
    .innerJoin(s.patients, eq(s.patients.id, s.formSubmissions.patientId))
    .where(and(eq(s.formSubmissions.practiceId, ctx.practiceId), eq(s.formSubmissions.id, Number(submissionId)), eq(s.formSubmissions.patientId, Number(id))));
  if (!row) notFound();
  const { sub, patient } = row;
  await audit(ctx, "print", "form_submission", sub.id, { patientId: patient.id });
  const fmt = (d: Date) => d.toLocaleString("en-US", { timeZone: ctx.practice.timezone, month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  return (
    <div className="mx-auto max-w-3xl bg-white p-8 text-[13px] text-black print:p-0">
      <div className="mb-4 flex justify-end print:hidden"><PrintButton /></div>
      <header className="border-b border-black pb-2">
        <div className="text-[11px] tracking-wide uppercase">{ctx.practice.name}</div>
        <h1 className="text-[18px] font-semibold">{sub.templateName}</h1>
        <div>{patient.firstName} {patient.lastName} · Chart #{patient.chartNo} · born {formatDate(patient.birthDate)}</div>
        <div className="text-[11px] text-neutral-600">Completed {fmt(sub.createdAt)} · form version {sub.templateVersion}</div>
      </header>
      <dl className="mt-3">
        {sub.fields.map((f) => {
          if (f.type === "heading") return <h2 key={f.id} className="mt-4 mb-1 border-b border-neutral-300 text-[14px] font-semibold">{f.label}</h2>;
          if (f.type === "statement") return <p key={f.id} className="my-2 leading-relaxed">{f.label}</p>;
          if (!isInput(f)) return null;
          const v = sub.answers[f.id];
          const text = v == null || v === "" || (Array.isArray(v) && !v.length) ? "—" : f.type === "yesno" ? `${v === "yes" ? "Yes" : "No"}${sub.answers[`${f.id}__details`] ? ` — ${sub.answers[`${f.id}__details`]}` : ""}` : Array.isArray(v) ? v.join(", ") : v;
          return (
            <div key={f.id} className="grid grid-cols-[1fr_1fr] gap-4 border-b border-neutral-200 py-1">
              <dt className="text-neutral-700">{f.label}</dt>
              <dd className="font-medium">{text}</dd>
            </div>
          );
        })}
      </dl>
      {sub.signature && (
        <div className="mt-6">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={sub.signature} alt="Signature" className="h-20" />
          <div className="border-t border-black pt-1">Signed by {sub.signedName} on {sub.signedAt ? fmt(sub.signedAt) : ""}</div>
        </div>
      )}
      <footer className="mt-8 text-[10px] text-neutral-500">
        Submitted electronically{sub.ip ? ` from ${sub.ip}` : ""}. SHA-256 of the questions, answers and signature: {sub.contentHash}

      </footer>
    </div>
  );
}
