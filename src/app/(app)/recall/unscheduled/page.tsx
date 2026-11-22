import { Suspense } from "react";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { RecallTabs } from "@/components/recall-tabs";
import { getContext } from "@/lib/session";
import { listProviders } from "@/server/queries";
import { unscheduledTreatment, type UnscheduledFilters } from "@/db/followup";
import { isDevOutbox } from "@/jobs/transport";
import { UnscheduledList } from "./unscheduled-list";

export const metadata: Metadata = { title: "Unscheduled treatment" };

export default function UnscheduledPage({ searchParams }: PageProps<"/recall/unscheduled">) {
  return (
    <div className="flex flex-col">
      <RecallTabs active="unscheduled" />
      <Suspense fallback={<div className="p-6 text-muted">Loading unscheduled treatment…</div>}>
        <Unscheduled searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

async function Unscheduled({ searchParams }: { searchParams: PageProps<"/recall/unscheduled">["searchParams"] }) {
  const sp = await searchParams;
  const ctx = await getContext();
  if (!ctx.can("schedule.view")) return <NoAccess role={ctx.user.role} what="the unscheduled treatment list" />;
  const plan = one(sp.plan);
  const f: UnscheduledFilters = {
    plan: plan === "accepted" || plan === "proposed" ? plan : "all",
    providerId: Number(one(sp.prov)) || null,
    minCents: Math.max(0, Math.round(Number(one(sp.min)) || 0)) * 100,
    olderThanDays: [30, 90, 180].includes(Number(one(sp.age))) ? Number(one(sp.age)) : 0,
    hideBooked: one(sp.hide) === "1",
  };
  const [rows, providers] = await Promise.all([unscheduledTreatment(ctx.db, ctx.practiceId, ctx.today, f), listProviders(ctx)]);
  return (
    <UnscheduledList
      rows={rows}
      filters={f}
      today={ctx.today}
      providers={providers.filter((p) => p.kind === "dentist" || p.kind === "hygienist").map((p) => ({ id: p.id, abbr: p.abbr, name: `${p.firstName} ${p.lastName}` }))}
      practice={{ name: ctx.practice.name, phone: ctx.practice.phone ?? "the office" }}
      devOutbox={isDevOutbox()}
      canEdit={ctx.can("schedule.edit")}
    />
  );
}
