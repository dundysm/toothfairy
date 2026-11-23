import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { asc, eq } from "drizzle-orm";
import { schema as s } from "@/db";
import { getContext } from "@/lib/session";
import { NoAccess } from "@/components/no-access";
import { describeFilter, SOURCES, starters } from "@/lib/report-builder";

export const metadata: Metadata = { title: "Custom reports" };

export default function CustomReportsPage() {
  return (
    <div className="p-6">
      <div className="mb-1 flex items-baseline gap-4">
        <Link className="text-[12.5px] text-muted hover:text-ink hover:underline" href="/reports">← Reports</Link>
        <h1 className="text-[17px] font-semibold tracking-tight">Custom reports</h1>
      </div>
      <p className="mb-4 max-w-3xl text-[12.5px] text-muted">
        Pick what to report on, the columns, filters and sort, then view it, print it or download it as a spreadsheet (CSV). Summarize a column (total, count, average) to group by
        the others. Saved reports are shared with everyone who can see reports, and every download is recorded in the audit log.
      </p>
      <Suspense fallback={<div className="text-muted">Loading…</div>}>
        <List />
      </Suspense>
    </div>
  );
}

async function List() {
  const ctx = await getContext();
  if (!ctx.can("reports.view")) return <NoAccess role={ctx.user.role} what="reports" />;
  const saved = await ctx.db.select().from(s.savedReports).where(eq(s.savedReports.practiceId, ctx.practiceId)).orderBy(asc(s.savedReports.name));
  const users = await ctx.db.select({ id: s.users.id, name: s.users.name }).from(s.users).where(eq(s.users.practiceId, ctx.practiceId));
  const who = new Map(users.map((u) => [u.id, u.name]));
  const can = (src: keyof typeof SOURCES) => ctx.can(SOURCES[src].permission);
  const ready = starters(ctx.today).filter((st) => can(st.spec.source));
  const sources = Object.values(SOURCES).filter((src) => can(src.key));

  return (
    <div className="flex flex-col gap-4">
      <div className="card px-4 py-3">
        <h2 className="text-[13px] font-semibold">New report</h2>
        <div className="mt-2 grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-2">
          {sources.map((src) => (
            <Link key={src.key} href={`/reports/custom/edit?source=${src.key}`} className="rounded-md border border-line px-3 py-2 hover:border-accent/50 hover:bg-accent-soft/40">
              <div className="text-[13px] font-medium">{src.label}</div>
              <div className="text-[11.5px] text-muted">{src.description}</div>
            </Link>
          ))}
        </div>
      </div>

      <div className="card overflow-hidden">
        <h2 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Saved reports</h2>
        <table className="table">
          <thead>
            <tr><th>Name</th><th>Of</th><th>Filters</th><th>Last changed</th><th /></tr>
          </thead>
          <tbody>
            {saved.map((r) => (
              <tr key={r.id} className="align-top">
                <td>
                  <Link className="font-medium hover:underline" href={`/reports/custom/edit?id=${r.id}`}>{r.name}</Link>
                  {r.description && <div className="text-[11.5px] text-muted">{r.description}</div>}
                </td>
                <td className="text-muted">{SOURCES[r.spec.source]?.label ?? r.spec.source}</td>
                <td className="text-[12px] text-muted">{r.spec.filters.map((f) => describeFilter(r.spec.source, f, ctx.today)).join("; ") || "—"}</td>
                <td className="whitespace-nowrap text-[12px] text-muted">
                  {r.updatedAt.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: ctx.practice.timezone })}
                  {r.updatedBy && who.get(r.updatedBy) ? ` · ${who.get(r.updatedBy)}` : ""}
                </td>
                <td className="whitespace-nowrap text-right">
                  {can(r.spec.source) && <a className="btn btn-sm" href={`/api/reports/csv?id=${r.id}`}>CSV</a>}
                </td>
              </tr>
            ))}
            {!saved.length && <tr><td colSpan={5} className="py-6 text-center text-muted">Nothing saved yet. Start from a ready-made report below or a new one above, then Save.</td></tr>}
          </tbody>
        </table>
      </div>

      <div className="card overflow-hidden">
        <h2 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Ready-made reports</h2>
        <table className="table">
          <tbody>
            {ready.map((st) => (
              <tr key={st.key}>
                <td>
                  <Link className="font-medium hover:underline" href={`/reports/custom/edit?starter=${st.key}`}>{st.name}</Link>
                  <div className="text-[12px] text-muted">{st.description}</div>
                </td>
                <td className="whitespace-nowrap text-[12.5px] text-muted">{SOURCES[st.spec.source].label}</td>
                <td className="whitespace-nowrap text-right"><a className="btn btn-sm" href={`/api/reports/csv?starter=${st.key}`}>CSV</a></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
