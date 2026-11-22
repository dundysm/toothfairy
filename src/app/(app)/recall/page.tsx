import { Suspense } from "react";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { RecallTabs } from "@/components/recall-tabs";
import { addDays, isISODate } from "@/lib/dates";
import { getContext } from "@/lib/session";
import { listProviders } from "@/server/queries";
import { listRecallTypes, listReminderRules, recallList } from "@/server/recall";
import { isDevOutbox } from "@/jobs/transport";
import { RecallList } from "./recall-list";

export const metadata: Metadata = { title: "Recall" };

export default function RecallPage({ searchParams }: PageProps<"/recall">) {
  return (
    <div className="flex flex-col">
      <RecallTabs active="list" />
      <Suspense fallback={<div className="p-6 text-muted">Loading recall list…</div>}>
        <Recall searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

async function Recall({ searchParams }: { searchParams: PageProps<"/recall">["searchParams"] }) {
  const sp = await searchParams;
  const ctx = await getContext();
  if (!ctx.can("schedule.view")) return <NoAccess role={ctx.user.role} what="the recall list" />;
  const range = one(sp.range) ?? "30";
  const from = range === "custom" && isISODate(one(sp.from)) ? one(sp.from)! : null;
  const to =
    range === "overdue" ? addDays(ctx.today, -1) : range === "custom" && isISODate(one(sp.to)) ? one(sp.to)! : addDays(ctx.today, range === "60" ? 60 : range === "90" ? 90 : 30);
  const typeId = Number(one(sp.type)) || null;
  const providerId = Number(one(sp.prov)) || null;
  const showRaw = one(sp.show);
  const show = showRaw === "scheduled" || showRaw === "all" ? showRaw : "unscheduled";

  const [rows, types, providers, rules] = await Promise.all([
    recallList(ctx, { from, to, typeId, providerId, show }),
    listRecallTypes(ctx),
    listProviders(ctx),
    listReminderRules(ctx),
  ]);
  return (
    <RecallList
      rows={rows}
      today={ctx.today}
      filters={{ range, from: from ?? "", to, typeId, providerId, show }}
      types={types.map((t) => ({ id: t.id, name: t.name }))}
      providers={providers.map((p) => ({ id: p.id, abbr: p.abbr, name: `${p.firstName} ${p.lastName}` }))}
      rules={rules.filter((r) => r.kind === "recall").map((r) => ({ id: r.id, name: r.name, channel: r.channel, smsBody: r.smsBody, emailSubject: r.emailSubject, emailBody: r.emailBody, active: r.active, leadDays: r.leadDays }))}
      practice={{ name: ctx.practice.name, phone: ctx.practice.phone ?? "the office" }}
      devOutbox={isDevOutbox()}
      canEdit={ctx.can("schedule.edit")}
    />
  );
}
