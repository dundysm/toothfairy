import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { and, eq } from "drizzle-orm";
import { schema as s } from "@/db";
import { getContext } from "@/lib/session";
import { NoAccess } from "@/components/no-access";
import { runReport, type ReportResult } from "@/db/report-builder";
import { checkSpec, SOURCE_KEYS, SOURCES, starters, type ReportSpec, type SourceKey } from "@/lib/report-builder";
import { ReportBuilder } from "./report-builder";

export const metadata: Metadata = { title: "Custom report" };

export default function EditReportPage({ searchParams }: PageProps<"/reports/custom/edit">) {
  return (
    <div className="p-6">
      <div className="mb-3 flex items-baseline gap-4 print:hidden">
        <Link className="text-[12.5px] text-muted hover:text-ink hover:underline" href="/reports/custom">← Custom reports</Link>
      </div>
      <Suspense fallback={<div className="text-muted">Loading…</div>}>
        <Editor searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

async function Editor({ searchParams }: { searchParams: PageProps<"/reports/custom/edit">["searchParams"] }) {
  const sp = await searchParams;
  const ctx = await getContext();
  if (!ctx.can("reports.view")) return <NoAccess role={ctx.user.role} what="reports" />;
  const allowed = SOURCE_KEYS.filter((k) => ctx.can(SOURCES[k].permission));

  let initial: { id: number | null; name: string; description: string; spec: ReportSpec; from: string | null } | null = null;
  const id = Number(one(sp.id));
  if (Number.isInteger(id) && id > 0) {
    const [r] = await ctx.db.select().from(s.savedReports).where(and(eq(s.savedReports.practiceId, ctx.practiceId), eq(s.savedReports.id, id)));
    if (!r) return <p className="text-muted">That report no longer exists. <Link className="underline" href="/reports/custom">Back to custom reports</Link></p>;
    const c = checkSpec(r.spec);
    initial = { id: r.id, name: r.name, description: r.description ?? "", spec: c.ok ? c.spec : { ...r.spec, filters: [], sort: [] }, from: null };
  } else if (one(sp.starter)) {
    const st = starters(ctx.today).find((x) => x.key === one(sp.starter));
    if (st) initial = { id: null, name: st.name, description: st.description, spec: st.spec, from: st.name };
  }
  if (!initial) {
    const src = (allowed as string[]).includes(one(sp.source) ?? "") ? (one(sp.source) as SourceKey) : allowed[0];
    if (!src) return <NoAccess role={ctx.user.role} what="any report sources" />;
    initial = { id: null, name: "", description: "", spec: { source: src, columns: SOURCES[src].defaultColumns.map((field) => ({ field })), filters: [], sort: [] }, from: null };
  }
  if (!allowed.includes(initial.spec.source)) return <NoAccess role={ctx.user.role} what={SOURCES[initial.spec.source].label.toLowerCase()} />;

  const c = checkSpec(initial.spec);
  let firstRun: { result: ReportResult | null; error: string | null } = { result: null, error: c.ok ? null : c.error };
  if (c.ok) {
    try {
      firstRun = { result: await runReport(ctx.db, { P: ctx.practiceId, today: ctx.today, tz: ctx.practice.timezone }, c.spec, 500), error: null };
    } catch (e) {
      firstRun = { result: null, error: e instanceof Error ? e.message : String(e) };
    }
  }

  return <ReportBuilder firstRun={firstRun} key={`${initial.id ?? ""}|${one(sp.starter) ?? ""}|${one(sp.source) ?? ""}`} initial={initial} allowed={allowed} today={ctx.today} practiceName={ctx.practice.name} />;
}
