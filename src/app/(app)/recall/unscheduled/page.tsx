import { Suspense } from "react";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { RecallTabs } from "@/components/recall-tabs";
import { getContext } from "@/lib/session";
import { listProviders } from "@/server/queries";
import { plansPresented, unscheduledTreatment, type UnscheduledFilters } from "@/db/followup";
import { isDevOutbox } from "@/jobs/transport";
import { addDays } from "@/lib/dates";
import { acceptance, benefitYear, hasUsableBenefits, SORT_LABEL, sortFollowup, type FollowupSort } from "@/lib/treatment-followup";
import { withBenefits } from "@/server/followup";
import { UnscheduledList } from "./unscheduled-list";

export const metadata: Metadata = { title: "Treatment follow-up" };

export default function UnscheduledPage({ searchParams }: PageProps<"/recall/unscheduled">) {
  return (
    <div className="flex flex-col">
      <RecallTabs active="unscheduled" />
      <Suspense fallback={<div className="p-6 text-muted">Loading treatment follow-up…</div>}>
        <Unscheduled searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

async function Unscheduled({ searchParams }: { searchParams: PageProps<"/recall/unscheduled">["searchParams"] }) {
  const sp = await searchParams;
  const ctx = await getContext();
  if (!ctx.can("schedule.view")) return <NoAccess role={ctx.user.role} what="the treatment follow-up list" />;
  const plan = one(sp.plan);
  const f: UnscheduledFilters = {
    plan: plan === "accepted" || plan === "proposed" ? plan : "all",
    providerId: Number(one(sp.prov)) || null,
    minCents: Math.max(0, Math.round(Number(one(sp.min)) || 0)) * 100,
    olderThanDays: [30, 90, 180].includes(Number(one(sp.age))) ? Number(one(sp.age)) : 0,
    hideBooked: one(sp.hide) === "1",
  };
  const sort = (Object.keys(SORT_LABEL) as FollowupSort[]).includes(one(sp.sort) as FollowupSort) ? (one(sp.sort) as FollowupSort) : "amount";
  const insOnly = one(sp.ins) === "1";
  const [base, providers, plans] = await Promise.all([unscheduledTreatment(ctx.db, ctx.practiceId, ctx.today, f), listProviders(ctx), plansPresented(ctx.db, ctx.practiceId, addDays(ctx.today, -89), ctx.today)]);
  const all = await withBenefits(ctx, base);
  const rows = sortFollowup(insOnly ? all.filter(hasUsableBenefits) : all, sort);
  return (
    <UnscheduledList
      rows={rows}
      filters={f}
      sort={sort}
      insOnly={insOnly}
      benefitYear={benefitYear(ctx.today)}
      acceptance={acceptance(plans)}
      today={ctx.today}
      providers={providers.filter((p) => p.kind === "dentist" || p.kind === "hygienist").map((p) => ({ id: p.id, abbr: p.abbr, name: `${p.firstName} ${p.lastName}` }))}
      practice={{ name: ctx.practice.name, phone: ctx.practice.phone ?? "the office" }}
      devOutbox={isDevOutbox()}
      canEdit={ctx.can("schedule.edit")}
    />
  );
}
