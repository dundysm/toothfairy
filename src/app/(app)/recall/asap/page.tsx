import { Suspense } from "react";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { RecallTabs } from "@/components/recall-tabs";
import { getContext } from "@/lib/session";
import { listOperatories, listProviders } from "@/server/queries";
import { asapList } from "@/db/followup";
import { isDevOutbox } from "@/jobs/transport";
import { AsapListView } from "./asap-list";

export const metadata: Metadata = { title: "ASAP list" };

export default function AsapPage({ searchParams }: PageProps<"/recall/asap">) {
  return (
    <div className="flex flex-col">
      <RecallTabs active="asap" />
      <Suspense fallback={<div className="p-6 text-muted">Loading the ASAP list…</div>}>
        <Asap searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Asap({ searchParams }: { searchParams: PageProps<"/recall/asap">["searchParams"] }) {
  const sp = await searchParams;
  const ctx = await getContext();
  if (!ctx.can("schedule.view")) return <NoAccess role={ctx.user.role} what="the ASAP list" />;
  const [rows, providers, ops] = await Promise.all([asapList(ctx.db, ctx.practiceId, ctx.today), listProviders(ctx), listOperatories(ctx)]);
  const earlier = Number(Array.isArray(sp.earlier) ? sp.earlier[0] : sp.earlier);
  return (
    <AsapListView
      rows={rows}
      today={ctx.today}
      initialOpen={rows.some((r) => r.id === earlier) ? earlier : null}
      providers={providers.map((p) => ({ id: p.id, abbr: p.abbr, name: `${p.firstName} ${p.lastName}`, kind: p.kind }))}
      operatories={ops.map((o) => ({ id: o.id, name: o.name }))}
      practice={{ name: ctx.practice.name, phone: ctx.practice.phone ?? "the office" }}
      devOutbox={isDevOutbox()}
      canEdit={ctx.can("schedule.edit")}
    />
  );
}
