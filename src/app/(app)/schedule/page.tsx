import { Suspense } from "react";
import type { Metadata } from "next";
import { getContext } from "@/lib/session";
import { isISODate } from "@/lib/dates";
import { getAppointmentsForDay, getLocation, listOperatories, listProviders } from "@/server/queries";
import { NoAccess } from "@/components/no-access";
import { ScheduleBoard } from "./schedule-board";

export const metadata: Metadata = { title: "Schedule" };

export default function SchedulePage({ searchParams }: PageProps<"/schedule">) {
  return (
    <Suspense fallback={<div className="p-6 text-muted">Loading schedule…</div>}>
      <ScheduleData searchParams={searchParams} />
    </Suspense>
  );
}

async function ScheduleData({ searchParams }: { searchParams: PageProps<"/schedule">["searchParams"] }) {
  const sp = await searchParams;
  const ctx = await getContext();
  if (!ctx.can("schedule.view")) return <NoAccess role={ctx.user.role} what="the schedule" />;
  const date = isISODate(sp.date) ? sp.date : ctx.today;
  const loc = await getLocation(ctx);
  const ops = await listOperatories(ctx);
  const providers = await listProviders(ctx);
  const appts = await getAppointmentsForDay(ctx, date);
  return (
    <ScheduleBoard
      date={date}
      today={ctx.today}
      location={{ name: loc.name, opensMin: loc.opensMin, closesMin: loc.closesMin, slotMin: loc.slotMin }}
      operatories={ops.map((o) => ({ id: o.id, name: o.name }))}
      providers={providers.map((p) => ({ id: p.id, abbr: p.abbr, name: `${p.firstName} ${p.lastName}`, kind: p.kind, color: p.color }))}
      appointments={appts}
      canEdit={ctx.can("schedule.edit")}
    />
  );
}
