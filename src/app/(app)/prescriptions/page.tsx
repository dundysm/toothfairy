import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { PrintButton } from "@/components/print-button";
import { CsvButton } from "@/components/csv-button";
import { RxTabs } from "@/components/rx-tabs";
import { rxLog } from "@/db/rx";
import { addDays, formatDate, isISODate } from "@/lib/dates";
import { dispenseLabel, rxTitle } from "@/lib/rx";
import { audit, getContext } from "@/lib/session";
import { listProviders } from "@/server/queries";

export const metadata: Metadata = { title: "Prescription log" };

export default function PrescriptionLogPage({ searchParams }: PageProps<"/prescriptions">) {
  return (
    <div className="flex flex-col">
      <RxTabs active="log" />
      <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
        <Log searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Every prescription written in a date range; "controlled only" is the log a DEA or board audit asks for. */
async function Log({ searchParams }: { searchParams: PageProps<"/prescriptions">["searchParams"] }) {
  const sp = await searchParams;
  const ctx = await getContext();
  if (!ctx.can("rx.write") && !ctx.can("reports.view")) return <NoAccess role={ctx.user.role} what="the prescription log" />;
  const to = isISODate(one(sp.to)) ? one(sp.to)! : ctx.today;
  const from = isISODate(one(sp.from)) ? one(sp.from)! : addDays(to, -89);
  const controlled = one(sp.controlled) === "1";
  const providerId = Number(one(sp.prov)) || null;
  const [rows, providers] = await Promise.all([rxLog(ctx.db, ctx.practiceId, from, to, { controlled, providerId }), listProviders(ctx)]);
  await audit(ctx, "view", "prescription_log", null, { from, to, controlled, providerId });
  const live = rows.filter((r) => !r.voidedAt);

  return (
    <div className="p-6">
      <form className="flex flex-wrap items-end gap-2 print:hidden" action="/prescriptions">
        <label className="flex flex-col gap-1">
          <span className="label">From</span>
          <input name="from" type="date" className="input" defaultValue={from} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="label">To</span>
          <input name="to" type="date" className="input" defaultValue={to} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="label">Prescriber</span>
          <select name="prov" className="input" defaultValue={providerId ?? ""}>
            <option value="">All</option>
            {providers.filter((p) => p.kind === "dentist").map((p) => <option key={p.id} value={p.id}>Dr. {p.firstName} {p.lastName}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2 pb-2 text-[13px]">
          <input type="checkbox" name="controlled" value="1" defaultChecked={controlled} /> Controlled substances only
        </label>
        <button className="btn">Run</button>
        <div className="ml-auto flex items-center gap-2">
          <CsvButton
            className="btn"
            name={`Prescription log ${from} to ${to}${controlled ? " controlled" : ""}`}
            today={ctx.today}
            header={["Written on", "Patient", "Chart #", "Birth date", "Prescription", "Schedule", "Dispense", "Refills", "Prescriber", "Voided", "Void reason"]}
            rows={rows.map((r) => [r.writtenOn, r.patientName, r.chartNo, r.birthDate, rxTitle(r), r.schedule ? `C-${r.schedule}` : null, dispenseLabel(r), r.refills, r.providerName, r.voidedAt ? "Yes" : "No", r.voidReason])}
          />
          <PrintButton />
        </div>
      </form>
      <p className="mt-3 text-[13px] text-muted">
        {formatDate(from)} – {formatDate(to)}: {live.length} prescription{live.length === 1 ? "" : "s"}
        {rows.length > live.length ? `, ${rows.length - live.length} voided` : ""}
        {controlled ? " (controlled substances)" : ""}
      </p>
      <div className="card mt-2 overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Patient</th>
              <th>Prescription</th>
              <th>Disp</th>
              <th>Refills</th>
              <th>Prescriber</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className={`align-top ${r.voidedAt ? "text-muted" : ""}`}>
                <td className="whitespace-nowrap">{formatDate(r.writtenOn)}</td>
                <td>
                  <Link className="hover:underline" href={`/patients/${r.patientId}?tab=rx`}>{r.patientName}</Link>
                  <div className="text-[11px] text-muted">#{r.chartNo}{r.birthDate ? ` · DOB ${formatDate(r.birthDate)}` : ""}</div>
                </td>
                <td>
                  <Link className={`hover:underline ${r.voidedAt ? "line-through" : ""}`} href={`/prescriptions/${r.id}`}>{rxTitle(r)}</Link>
                  {r.schedule && <span className="ml-1.5 rounded bg-warn-soft px-1 text-[10px] font-semibold text-warn">C-{r.schedule}</span>}
                  {r.voidedAt && <div className="text-[11px]">Voided: {r.voidReason}</div>}
                </td>
                <td className="whitespace-nowrap">{dispenseLabel(r)}</td>
                <td>{r.refills}</td>
                <td className="whitespace-nowrap">{r.providerName}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={6} className="py-8 text-center text-muted">No prescriptions in this range.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
