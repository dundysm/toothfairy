import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { addressLines, Letterhead } from "@/components/letterhead";
import { NoAccess } from "@/components/no-access";
import { rxForPrint } from "@/db/rx";
import { formatDate } from "@/lib/dates";
import { dispenseLabel, quantityInWords, rxTitle } from "@/lib/rx";
import { audit, getContext } from "@/lib/session";
import { PrintRxButton } from "./print-rx-button";

export const metadata: Metadata = { title: "Prescription" };
type Props = PageProps<"/prescriptions/[id]">;

export default function PrescriptionPage({ params }: Props) {
  return (
    <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
      <Pad params={params} />
    </Suspense>
  );
}

/** The prescription as it's handed to the patient: prescriber, patient, ℞, signature line. */
async function Pad({ params }: Pick<Props, "params">) {
  const { id } = await params;
  const ctx = await getContext();
  if (!ctx.can("chart.view")) return <NoAccess role={ctx.user.role} what="prescriptions" />;
  const r = await rxForPrint(ctx.db, ctx.practiceId, Number(id) || 0);
  if (!r) notFound();
  await audit(ctx, "view", "prescription", r.rx.id);
  const { rx, patient: p, provider: dr } = r;
  const addr = addressLines(p);

  return (
    <div className="mx-auto max-w-2xl p-6 print:max-w-none print:p-0">
      <div className="mb-4 flex items-center print:hidden">
        <Link href={`/patients/${p.id}?tab=rx`} className="text-xs text-muted hover:underline">← {p.firstName} {p.lastName}&apos;s prescriptions</Link>
        <div className="ml-auto">{!rx.voidedAt && <PrintRxButton id={rx.id} />}</div>
      </div>
      <article className="card relative flex flex-col gap-4 overflow-hidden p-6 text-[13px] print:border-0 print:p-0">
        {rx.voidedAt && <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[96px] font-bold tracking-widest text-danger/20 -rotate-12">VOID</div>}
        <Letterhead
          practice={ctx.practice}
          right={
            <>
              <div className="text-[14px] font-semibold">Dr. {dr.firstName} {dr.lastName}, DDS</div>
              {dr.npi && <div>NPI {dr.npi}</div>}
              {dr.license && <div>License {dr.license}</div>}
              {/* the DEA number goes only on controlled-substance prescriptions */}
              {rx.schedule && dr.dea && <div>DEA {dr.dea}</div>}
            </>
          }
        />

        <div className="grid grid-cols-[1fr_auto] gap-4 border-y border-line py-3">
          <div>
            <div className="label">Patient</div>
            <div className="text-[14px] font-semibold">{p.firstName} {p.lastName}</div>
            {p.birthDate && <div>DOB {formatDate(p.birthDate)}</div>}
            {addr.map((l) => <div key={l}>{l}</div>)}
          </div>
          <div className="text-right">
            <div className="label">Date</div>
            <div className="font-medium">{formatDate(rx.writtenOn)}</div>
            {rx.printCount > 0 && !rx.voidedAt && <div className="mt-1 text-[11px] font-semibold text-muted uppercase">Reprint</div>}
          </div>
        </div>

        <section className="flex gap-4">
          <div className="font-serif text-[44px] leading-none">℞</div>
          <div className="flex-1 space-y-2">
            <div className="text-[16px] font-semibold">
              {rxTitle(rx)}
              {rx.schedule && <span className="ml-2 rounded border border-ink px-1 text-[11px]">C-{rx.schedule}</span>}
            </div>
            <div><span className="text-muted">Disp:</span> {dispenseLabel(rx)}{rx.form ? ` ${rx.form}${rx.quantity === 1 ? "" : "s"}` : ""}</div>
            <div><span className="text-muted">Sig:</span> {rx.sig}</div>
            <div>
              <span className="text-muted">Refills:</span> {rx.refills === 0 ? "None" : rx.schedule ? `${rx.refills} (${quantityInWords(rx.refills)})` : rx.refills}
            </div>
            {rx.note && <div><span className="text-muted">Note:</span> {rx.note}</div>}
          </div>
        </section>

        <section className="mt-6 grid grid-cols-2 items-end gap-6">
          <div className="text-[12px]">
            <div className="flex items-center gap-2"><span className="inline-block h-3.5 w-3.5 border border-ink text-center text-[10px] leading-3">{rx.dispenseAsWritten ? "" : "✓"}</span> Substitution permitted</div>
            <div className="mt-1 flex items-center gap-2"><span className="inline-block h-3.5 w-3.5 border border-ink text-center text-[10px] leading-3">{rx.dispenseAsWritten ? "✓" : ""}</span> Dispense as written</div>
          </div>
          <div>
            <div className="h-10 border-b border-ink" />
            <div className="mt-1 text-[12px]">Dr. {dr.firstName} {dr.lastName}, DDS</div>
          </div>
        </section>
        {rx.voidedAt && <p className="text-[12px] text-danger">Voided {formatDate(rx.voidedAt.toISOString().slice(0, 10))}: {rx.voidReason}</p>}
      </article>
    </div>
  );
}
