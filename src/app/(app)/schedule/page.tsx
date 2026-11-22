import { Suspense } from "react";
import type { Metadata } from "next";
import { getContext } from "@/lib/session";
import { isISODate } from "@/lib/dates";
import { getAppointmentsForDay, getLocation, getPatient, listOperatories, listProviders } from "@/server/queries";
import { listRecallTypes, reminderHistory } from "@/server/recall";
import { bookingsForAppointments, bookingsToReview } from "@/server/booking";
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
  const recallTypes = await listRecallTypes(ctx);
  const history = await reminderHistory(ctx, appts.map((a) => a.id));
  const online = await bookingsForAppointments(ctx, appts.filter((a) => a.source === "online").map((a) => a.id));
  const toReview = ctx.can("schedule.edit") ? await bookingsToReview(ctx) : 0;
  // booking from the recall list: /schedule?date=…&book=<patientId>&recall=<typeId>
  const bookId = Number(sp.book);
  const bookPatient = ctx.can("schedule.edit") && Number.isInteger(bookId) && bookId > 0 ? await getPatient(ctx, bookId) : null;
  const bookRecall = recallTypes.find((t) => t.id === Number(sp.recall)) ?? null;
  return (
    <ScheduleBoard
      date={date}
      today={ctx.today}
      location={{ name: loc.name, opensMin: loc.opensMin, closesMin: loc.closesMin, slotMin: loc.slotMin }}
      operatories={ops.map((o) => ({ id: o.id, name: o.name }))}
      providers={providers.map((p) => ({ id: p.id, abbr: p.abbr, name: `${p.firstName} ${p.lastName}`, kind: p.kind, color: p.color }))}
      appointments={appts}
      canEdit={ctx.can("schedule.edit")}
      recallTypes={recallTypes.map((t) => ({ id: t.id, name: t.name }))}
      reminders={Object.fromEntries(history)}
      timezone={ctx.practice.timezone}
      online={online}
      toReview={toReview}
      bookFor={
        bookPatient
          ? {
              patient: { id: bookPatient.id, chartNo: bookPatient.chartNo, firstName: bookPatient.firstName, lastName: bookPatient.lastName, birthDate: bookPatient.birthDate, phone: bookPatient.phone },
              recallTypeId: bookRecall?.id ?? null,
              recallName: bookRecall?.name ?? null,
              minutes: bookRecall?.minutes ?? null,
            }
          : null
      }
    />
  );
}
