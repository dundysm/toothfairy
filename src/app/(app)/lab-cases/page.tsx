import { Suspense } from "react";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { LabTabs } from "@/components/lab-tabs";
import { closedDates, labCaseRows, listLabs, type LabView } from "@/db/lab";
import { needsAttention } from "@/lib/lab";
import { getContext } from "@/lib/session";
import { listProviders } from "@/server/queries";
import { CaseList } from "./case-list";

export const metadata: Metadata = { title: "Lab cases" };

export default function LabCasesPage({ searchParams }: PageProps<"/lab-cases">) {
  return (
    <div className="flex flex-col">
      <LabTabs active="cases" />
      <Suspense fallback={<div className="p-6 text-muted">Loading lab cases…</div>}>
        <Cases searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const VIEWS: LabView[] = ["attention", "unsent", "out", "back", "open", "done"];

async function Cases({ searchParams }: { searchParams: PageProps<"/lab-cases">["searchParams"] }) {
  const sp = await searchParams;
  const ctx = await getContext();
  if (!ctx.can("schedule.view")) return <NoAccess role={ctx.user.role} what="lab cases" />;
  const labId = Number(one(sp.lab)) || null;
  const providerId = Number(one(sp.prov)) || null;
  const open = await labCaseRows(ctx.db, ctx.practiceId, ctx.today, { view: "open", labId, providerId });
  const counts = {
    attention: open.filter((r) => needsAttention(r.alert)).length,
    unsent: open.filter((r) => r.status === "created").length,
    out: open.filter((r) => r.status === "sent").length,
    back: open.filter((r) => r.status === "received").length,
    open: open.length,
  };
  const asked = one(sp.view) as LabView | undefined;
  const view: LabView = asked && VIEWS.includes(asked) ? asked : counts.attention ? "attention" : "open";
  const [rows, labs, providers, closed] = await Promise.all([
    view === "open" ? open : labCaseRows(ctx.db, ctx.practiceId, ctx.today, { view, labId, providerId }),
    listLabs(ctx.db, ctx.practiceId),
    listProviders(ctx),
    closedDates(ctx.db, ctx.practiceId),
  ]);
  return (
    <CaseList
      rows={rows}
      view={view}
      counts={counts}
      filters={{ labId, providerId }}
      labs={labs.map((l) => ({ id: l.id, name: l.name, turnaroundDays: l.turnaroundDays, turnarounds: l.turnarounds, active: l.active }))}
      dentists={providers.filter((p) => p.kind === "dentist").map((p) => ({ id: p.id, name: `${p.firstName} ${p.lastName}`, abbr: p.abbr }))}
      defaultProviderId={ctx.user.providerId}
      closed={closed}
      today={ctx.today}
      canEdit={ctx.can("schedule.edit")}
      canChart={ctx.can("chart.edit")}
    />
  );
}
