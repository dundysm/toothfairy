import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { eq } from "drizzle-orm";
import { schema as s } from "@/db";
import { Letterhead } from "@/components/letterhead";
import { NoAccess } from "@/components/no-access";
import { PrintButton } from "@/components/print-button";
import { labCaseDetail } from "@/db/lab";
import { ageFrom, formatDate, minToLabel } from "@/lib/dates";
import { ENCLOSURES } from "@/lib/lab";
import { audit, getContext } from "@/lib/session";

export const metadata: Metadata = { title: "Lab slip" };
type Props = PageProps<"/lab-cases/[id]/slip">;

export default function LabSlipPage({ params }: Props) {
  return (
    <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
      <Slip params={params} />
    </Suspense>
  );
}

const SEX: Record<string, string> = { F: "Female", M: "Male", X: "X", U: "" };

/** The prescription that goes in the box: practice, dentist, patient, teeth, shade, what's enclosed, when it's needed. */
async function Slip({ params }: Pick<Props, "params">) {
  const { id } = await params;
  const ctx = await getContext();
  if (!ctx.can("schedule.view")) return <NoAccess role={ctx.user.role} what="lab cases" />;
  const d = await labCaseDetail(ctx.db, ctx.practiceId, Number(id) || 0, ctx.today);
  if (!d) notFound();
  const [dentist] = d.c.providerId ? await ctx.db.select().from(s.providers).where(eq(s.providers.id, d.c.providerId)) : [];
  await audit(ctx, "print", "lab_case", d.c.id);
  const c = d.c;
  const age = ageFrom(d.birthDate, ctx.today);
  // what the practice needs it by: the seat visit, else the due date
  const needBy = d.seat?.date ?? c.dueOn;

  return (
    <div className="mx-auto max-w-3xl p-6 print:max-w-none print:p-0">
      <div className="mb-4 flex items-center print:hidden">
        <Link href={`/lab-cases/${c.id}`} className="text-xs text-muted hover:underline">← Case #{c.id}</Link>
        <div className="ml-auto"><PrintButton /></div>
      </div>
      <article className="card flex flex-col gap-4 p-6 text-[13px] print:border-0 print:p-0">
        <Letterhead
          practice={ctx.practice}
          right={
            <>
              <div className="text-[15px] font-semibold">Lab prescription</div>
              <div>Case #{c.id}{c.labCaseNo ? ` · lab #${c.labCaseNo}` : ""}</div>
              <div>Written {formatDate(c.createdAt.toISOString().slice(0, 10))}</div>
            </>
          }
        />

        <div className="grid grid-cols-2 gap-4 border-y border-line py-3">
          <div>
            <div className="label">To</div>
            <div className="font-semibold">{d.lab.name}</div>
            {d.lab.address && <div>{d.lab.address}</div>}
            {d.lab.phone && <div>{d.lab.phone}</div>}
            {d.lab.accountNo && <div className="text-muted">Our account: {d.lab.accountNo}</div>}
          </div>
          <div>
            <div className="label">Patient</div>
            <div className="font-semibold">{d.patientName}</div>
            <div>{[age != null ? `Age ${age}` : "", SEX[d.sex] ?? ""].filter(Boolean).join(" · ") || "—"}</div>
            <div className="text-muted">Chart #{d.chartNo}</div>
          </div>
        </div>

        <section>
          <div className="label">Case</div>
          <div className="text-[15px] font-semibold">{c.description}</div>
          {d.items.length > 0 && (
            <table className="table mt-1">
              <thead><tr><th>Tooth / area</th><th>Procedure</th><th>Code</th></tr></thead>
              <tbody>
                {d.items.map((i) => (
                  <tr key={i.chartEntryId}>
                    <td className="font-medium">{i.tooth ? `#${i.tooth}${i.surfaces ? ` ${i.surfaces}` : ""}` : (i.area ?? "—")}</td>
                    <td>{i.description}</td>
                    <td className="font-mono">{i.code}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {c.remakeReason && <p className="mt-2 rounded-md border border-warn/40 px-3 py-2"><strong>Remake</strong> of case #{c.remakeOfId}: {c.remakeReason}</p>}
        </section>

        <section className="grid grid-cols-3 gap-4">
          <div><div className="label">Material</div><div className="font-medium">{c.material ?? "—"}</div></div>
          <div><div className="label">Shade</div><div className="font-medium">{c.shade ?? "—"}</div></div>
          <div>
            <div className="label">Needed back by</div>
            <div className="font-medium">{needBy ? formatDate(needBy, { weekday: "short", month: "short", day: "numeric", year: "numeric" }) : "—"}</div>
            {d.seat && <div className="text-[11.5px] text-muted">patient seated {minToLabel(d.seat.startMin)}</div>}
          </div>
        </section>

        <section>
          <div className="label">Enclosed</div>
          <div className="mt-1 grid grid-cols-3 gap-1">
            {ENCLOSURES.map((x) => (
              <div key={x} className="flex items-center gap-1.5">
                <span className="inline-block h-3.5 w-3.5 border border-ink text-center text-[10px] leading-3">{c.enclosures.includes(x) ? "✓" : ""}</span>
                {x}
              </div>
            ))}
          </div>
        </section>

        <section>
          <div className="label">Instructions</div>
          <p className="min-h-16 whitespace-pre-wrap">{c.instructions ?? ""}</p>
        </section>

        <section className="mt-4 grid grid-cols-2 gap-6">
          <div>
            <div className="h-8 border-b border-ink" />
            <div className="mt-1 text-[12px]">
              {dentist ? `Dr. ${dentist.firstName} ${dentist.lastName}` : "Dentist"} — signature
              {dentist?.npi && <span className="text-muted"> · NPI {dentist.npi}</span>}
            </div>
          </div>
          <div>
            <div className="h-8 border-b border-ink" />
            <div className="mt-1 text-[12px]">Date</div>
          </div>
        </section>
      </article>
    </div>
  );
}
