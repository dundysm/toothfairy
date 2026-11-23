import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { PrintButton } from "@/components/print-button";
import { CsvButton } from "@/components/csv-button";
import { dollars } from "@/lib/report-builder";
import { ReferralTabs } from "@/components/referral-tabs";
import { sourcesReport } from "@/db/referrals";
import { addDays, formatDate, isISODate } from "@/lib/dates";
import { money } from "@/lib/money";
import { getContext } from "@/lib/session";

export const metadata: Metadata = { title: "Referral sources" };

export default function SourcesPage({ searchParams }: PageProps<"/referrals/sources">) {
  return (
    <div className="flex flex-col">
      <ReferralTabs active="sources" />
      <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
        <Sources searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Where new patients came from, what they've been charged since, and who to thank. */
async function Sources({ searchParams }: { searchParams: PageProps<"/referrals/sources">["searchParams"] }) {
  const sp = await searchParams;
  const ctx = await getContext();
  if (!ctx.can("reports.view")) return <NoAccess role={ctx.user.role} what="the referral sources report" />;
  const to = isISODate(one(sp.to)) ? one(sp.to)! : ctx.today;
  const from = isISODate(one(sp.from)) ? one(sp.from)! : addDays(to, -364);
  const rep = await sourcesReport(ctx.db, ctx.practiceId, from, to);
  const totalProd = rep.buckets.reduce((t, b) => t + b.productionCents, 0);

  return (
    <div className="flex flex-col gap-4 p-6">
      <form className="flex flex-wrap items-end gap-2 print:hidden" action="/referrals/sources">
        <label className="flex flex-col gap-1">
          <span className="label">New patients from</span>
          <input name="from" type="date" className="input" defaultValue={from} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="label">To</span>
          <input name="to" type="date" className="input" defaultValue={to} />
        </label>
        <button className="btn">Run</button>
        <div className="ml-auto flex items-center gap-2">
          <CsvButton
            className="btn"
            name={`Referral sources ${from} to ${to}`}
            today={ctx.today}
            header={["Source", "New patients", "Share %", "Production"]}
            rows={rep.buckets.map((b) => [b.source, b.patients, rep.total ? Math.round((b.patients / rep.total) * 100) : 0, dollars(b.productionCents)])}
          />
          <PrintButton />
        </div>
      </form>
      <p className="text-[13px] text-muted">
        {rep.total} new patient{rep.total === 1 ? "" : "s"} added {formatDate(from)} – {formatDate(to)}. Production is everything charged to them up to {formatDate(to)}.
      </p>

      <div className="grid gap-4 xl:grid-cols-2">
        <div className="card overflow-hidden">
          <div className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">By source</div>
          <table className="table">
            <thead>
              <tr>
                <th>Source</th>
                <th className="text-right">New patients</th>
                <th className="text-right">Share</th>
                <th className="text-right">Production</th>
              </tr>
            </thead>
            <tbody>
              {rep.buckets.map((b) => (
                <tr key={b.source}>
                  <td className={b.source === "Not recorded" ? "text-muted" : ""}>{b.source}</td>
                  <td className="text-right">{b.patients}</td>
                  <td className="text-right text-muted">{rep.total ? Math.round((b.patients / rep.total) * 100) : 0}%</td>
                  <td className="text-right">{money(b.productionCents)}</td>
                </tr>
              ))}
              {!rep.buckets.length && <tr><td colSpan={4} className="py-6 text-center text-muted">No new patients in this range.</td></tr>}
              {rep.buckets.length > 0 && (
                <tr className="font-semibold">
                  <td>Total</td>
                  <td className="text-right">{rep.total}</td>
                  <td />
                  <td className="text-right">{money(totalProd)}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="card overflow-hidden">
          <div className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Who referred them</div>
          <table className="table">
            <tbody>
              {rep.referrers.map((r) => {
                const due = r.patients.filter((p) => !p.thankedOn);
                return (
                  <tr key={`${r.kind}-${r.id}`} className="align-top">
                    <td>
                      {r.kind === "patient" ? <Link className="font-medium hover:underline" href={`/patients/${r.id}?tab=referrals`}>{r.name}</Link> : <span className="font-medium">{r.name}</span>}
                      <div className="text-[11px] text-muted">{r.kind === "patient" ? "Patient" : "Doctor"}</div>
                    </td>
                    <td className="text-[12.5px]">{r.patients.map((p) => p.name).join(", ")}</td>
                    <td className="text-right text-[12.5px] whitespace-nowrap">
                      {due.length ? (
                        ctx.can("patients.edit") ? <Link className="text-accent underline print:no-underline" href={`/referrals/thanks?${r.kind}=${r.id}`}>Thank ({due.length})</Link> : <span className="text-warn">{due.length} to thank</span>
                      ) : (
                        <span className="text-muted">Thanked</span>
                      )}
                    </td>
                  </tr>
                );
              })}
              {!rep.referrers.length && <tr><td className="py-6 text-center text-muted">No patient or doctor referrals in this range.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
