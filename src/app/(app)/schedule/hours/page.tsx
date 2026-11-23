import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { cleanHours, DEFAULT_HOURS } from "@/lib/availability";
import { addDays } from "@/lib/dates";
import { getContext } from "@/lib/session";
import { getLocation, listOperatories, listProviders } from "@/server/queries";
import { timeOffBetween } from "@/db/provider-hours";
import { ProviderHours, TimeOffList } from "./hours-editor";

export const metadata: Metadata = { title: "Provider hours" };

export default function ProviderHoursPage() {
  return (
    <div className="max-w-5xl p-6">
      <Link href="/schedule" className="text-xs text-muted hover:underline">← Schedule</Link>
      <h1 className="mt-1 text-[17px] font-semibold tracking-tight">Provider hours &amp; time off</h1>
      <p className="text-xs text-muted">When each provider works and the chair they usually use. The schedule shades the time they&apos;re not working and booking warns about it. Online booking only offers times inside both the office hours and theirs.</p>
      <Suspense fallback={<div className="mt-3 text-muted">Loading…</div>}>
        <Hours />
      </Suspense>
    </div>
  );
}

async function Hours() {
  const ctx = await getContext();
  if (!ctx.can("schedule.view")) return <NoAccess role={ctx.user.role} what="provider hours" />;
  const loc = await getLocation(ctx);
  const office = cleanHours(loc.hours ?? DEFAULT_HOURS);
  const providers = await listProviders(ctx);
  const ops = await listOperatories(ctx);
  // upcoming and recent time off: from a month ago to a year out
  const offs = await timeOffBetween(ctx.db, ctx.practiceId, addDays(ctx.today, -30), addDays(ctx.today, 365));
  const provs = providers.map((p) => ({ id: p.id, abbr: p.abbr, name: `${p.firstName} ${p.lastName}`, kind: p.kind, color: p.color, hours: p.hours ? cleanHours(p.hours) : null, defaultOperatoryId: p.defaultOperatoryId, dailyGoalCents: p.dailyGoalCents }));
  return (
    <>
      <ProviderHours providers={provs} office={office} ops={ops.map((o) => ({ id: o.id, name: o.name }))} canEdit={ctx.can("practice.manage")} />
      <TimeOffList providers={provs} offs={offs} today={ctx.today} canEdit={ctx.can("schedule.edit")} />
    </>
  );
}
