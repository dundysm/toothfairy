import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { Letterhead } from "@/components/letterhead";
import { NoAccess } from "@/components/no-access";
import { PrintButton } from "@/components/print-button";
import { ageFrom, formatDate } from "@/lib/dates";
import { compare, summarize } from "@/lib/perio";
import { audit, getContext } from "@/lib/session";
import { getPerioExam, listPerioExams } from "@/server/clinical";
import { getPatient } from "@/server/queries";
import { PerioGrid } from "../../../perio-grid";

export const metadata: Metadata = { title: "Perio chart (print)" };
type Props = PageProps<"/patients/[id]/perio/[examId]/print">;

export default function PrintPerioPage({ params }: Props) {
  return (
    <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
      <PrintPerio params={params} />
    </Suspense>
  );
}

async function PrintPerio({ params }: Pick<Props, "params">) {
  const { id, examId } = await params;
  const ctx = await getContext();
  if (!ctx.can("chart.view")) return <NoAccess role={ctx.user.role} what="the clinical record" />;
  const patient = await getPatient(ctx, Number(id));
  const r = await getPerioExam(ctx, Number(examId));
  if (!patient || !r || r.exam.patientId !== patient.id) notFound();
  await audit(ctx, "print", "perio_exam", r.exam.id, { patientId: patient.id });
  const e = r.exam;
  const prev = (await listPerioExams(ctx, patient.id)).find((x) => x.exam.examDate < e.examDate || (x.exam.examDate === e.examDate && x.exam.id < e.id));
  const cmp = prev ? compare(prev.exam.teeth, e.teeth) : null;
  const s = summarize(e.teeth);
  const age = ageFrom(patient.birthDate, ctx.today);

  return (
    <div className="mx-auto max-w-6xl p-6 print:max-w-none print:p-0">
      <div className="mb-4 flex items-center print:hidden">
        <Link href={`/patients/${patient.id}?tab=perio`} className="text-xs text-muted hover:underline">← Perio</Link>
        <div className="ml-auto"><PrintButton /></div>
      </div>
      <article className="card flex flex-col gap-3 p-6 print:border-0 print:p-0">
        <Letterhead
          practice={ctx.practice}
          right={
            <>
              <div className="text-[15px] font-semibold">Periodontal chart</div>
              <div>{patient.firstName} {patient.lastName} · Chart #{patient.chartNo}{age != null ? ` · ${age}y` : ""}</div>
              <div>Exam {formatDate(e.examDate)}{r.provider ? ` · ${r.provider.firstName} ${r.provider.lastName}` : ""}</div>
              <div className="text-muted">{e.finalizedAt ? `Finalized${r.finalizedByName ? ` by ${r.finalizedByName}` : ""}` : "In progress — not finalized"}</div>
            </>
          }
        />
        <PerioGrid teeth={e.teeth} delta={cmp?.delta} />
        <div className="grid grid-cols-2 gap-6 text-[12px] md:grid-cols-4">
          <div><div className="text-muted">Mean depth</div><div className="font-semibold">{s.meanPd ?? "—"} mm</div></div>
          <div><div className="text-muted">Sites 4–5 / ≥6 mm</div><div className="font-semibold">{s.sites4to5} / {s.sites6plus}</div></div>
          <div><div className="text-muted">Bleeding / plaque</div><div className="font-semibold">{s.bopPercent ?? "—"}% / {s.plaquePercent ?? "—"}%</div></div>
          <div><div className="text-muted">Diagnosis</div><div className="font-semibold">{[e.stage, e.grade].filter(Boolean).join(", ") || "—"}</div></div>
        </div>
        {cmp && prev && (
          <p className="text-[12px]">
            Since {formatDate(prev.exam.examDate)}: {cmp.worse} site{cmp.worse === 1 ? "" : "s"} deeper by 2+ mm, {cmp.better} improved by 2+ mm. Small numbers on the chart show the change per site.
          </p>
        )}
        {e.notes && <p className="text-[12px] whitespace-pre-wrap"><span className="text-muted">Notes: </span>{e.notes}</p>}
      </article>
    </div>
  );
}
