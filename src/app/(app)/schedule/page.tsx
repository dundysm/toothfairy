import { Suspense } from "react";
import type { Metadata } from "next";
import { getContext } from "@/lib/session";
import { addDays, isISODate } from "@/lib/dates";
import { dayOfWeek } from "@/lib/availability";
import { providerAvailability } from "@/db/provider-hours";
import { asapCount, proceduresOn } from "@/db/followup";
import { casesForAppointments } from "@/db/lab";
import { recallValues } from "@/db/production";
import { nextHygieneFor } from "@/db/reappointment";
import { addMonths } from "@/lib/recall";
import { isDevOutbox } from "@/jobs/transport";
import { getAppointmentsForRange, getLocation, getPatient, listOperatories, listProviders } from "@/server/queries";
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
  const view = sp.view === "week" ? "week" : "day";
  const filter = typeof sp.filter === "string" && /^(prov|op):\d+$/.test(sp.filter) ? sp.filter : null;
  // weeks start on Monday
  const from = view === "week" ? addDays(date, -((dayOfWeek(date) + 6) % 7)) : date;
  const to = view === "week" ? addDays(from, 6) : date;
  const loc = await getLocation(ctx);
  const ops = await listOperatories(ctx);
  const providers = await listProviders(ctx);
  const appts = await getAppointmentsForRange(ctx, from, to);
  const avail = await providerAvailability(ctx.db, ctx.practiceId, from, to);
  const recallTypes = await listRecallTypes(ctx);
  const history = await reminderHistory(ctx, appts.map((a) => a.id));
  const online = await bookingsForAppointments(ctx, appts.filter((a) => a.source === "online").map((a) => a.id));
  const toReview = ctx.can("schedule.edit") ? await bookingsToReview(ctx) : 0;
  const procs = await proceduresOn(ctx.db, ctx.practiceId, appts.map((a) => a.id));
  const asapN = await asapCount(ctx.db, ctx.practiceId, ctx.today);
  const labCases = await casesForAppointments(ctx.db, ctx.practiceId, appts.map((a) => a.id), ctx.today);
  // hygiene visits: is the next one booked? (shown in the side panel, so the desk can book it before the patient leaves)
  const nextHyg = await nextHygieneFor(ctx.db, ctx.practiceId, appts.map((a) => ({ id: a.id, patientId: a.patientId, date: a.date })));
  const hygType = recallTypes.find((t) => t.remind) ?? null;
  const weekday = (d: string): string => ([0, 6].includes(dayOfWeek(d)) ? weekday(addDays(d, 1)) : d);
  const nextHygiene = Object.fromEntries(
    Object.entries(nextHyg).map(([id, next]) => {
      const a = appts.find((x) => x.id === Number(id))!;
      const rt = recallTypes.find((t) => t.id === a.recallTypeId && t.remind) ?? hygType;
      return [id, { next, book: rt ? { recallTypeId: rt.id, date: weekday(addMonths(a.date, rt.intervalMonths)) } : null }];
    }),
  );
  const selectId = Number(sp.appt);
  // from Find a time: /schedule?date=…&slot=<chair>:<start>:<provider>&len=<minutes>
  const slotMatch = typeof sp.slot === "string" ? /^(\d+):(\d+):(\d+)$/.exec(sp.slot) : null;
  const len = Number(sp.len);
  const initialSlot =
    slotMatch && ops.some((o) => o.id === Number(slotMatch[1])) && providers.some((p) => p.id === Number(slotMatch[3]))
      ? { date, operatoryId: Number(slotMatch[1]), startMin: Number(slotMatch[2]), providerId: Number(slotMatch[3]), durationMin: Number.isInteger(len) && len >= 5 && len <= 480 ? len : null }
      : null;
  // booking from the recall list: /schedule?date=…&book=<patientId>&recall=<typeId>
  const bookId = Number(sp.book);
  const bookPatient = ctx.can("schedule.edit") && Number.isInteger(bookId) && bookId > 0 ? await getPatient(ctx, bookId) : null;
  const bookRecall = recallTypes.find((t) => t.id === Number(sp.recall)) ?? null;
  return (
    <ScheduleBoard
      // a new picked slot or search reopens the dialog (the board otherwise stays mounted between days)
      key={`${typeof sp.slot === "string" ? sp.slot : ""}|${sp.find === "1" ? "find" : ""}`}
      date={date}
      view={view}
      weekStart={from}
      filter={filter}
      avail={avail}
      office={{ hours: loc.hours ?? null, closedDates: loc.closedDates ?? [] }}
      today={ctx.today}
      location={{ name: loc.name, opensMin: loc.opensMin, closesMin: loc.closesMin, slotMin: loc.slotMin }}
      operatories={ops.map((o) => ({ id: o.id, name: o.name }))}
      providers={providers.map((p) => ({ id: p.id, abbr: p.abbr, name: `${p.firstName} ${p.lastName}`, kind: p.kind, color: p.color, goalCents: p.dailyGoalCents }))}
      recallValues={await recallValues(ctx.db, ctx.practiceId)}
      showProduction={ctx.can("ledger.view")}
      appointments={appts}
      canEdit={ctx.can("schedule.edit")}
      recallTypes={recallTypes.map((t) => ({ id: t.id, name: t.name }))}
      reminders={Object.fromEntries(history)}
      timezone={ctx.practice.timezone}
      online={online}
      toReview={toReview}
      procedures={procs}
      asapCount={asapN}
      labCases={labCases}
      nextHygiene={nextHygiene}
      initialSlot={initialSlot}
      openFind={sp.find === "1"}
      findPreset={{ durationMin: Number.isInteger(len) && len >= 5 && len <= 480 ? len : null, providerId: providers.find((p) => p.id === Number(sp.prov))?.id ?? null }}
      initialSelectedId={Number.isInteger(selectId) && appts.some((a) => a.id === selectId) ? selectId : null}
      canChart={ctx.can("chart.edit")}
      practice={{ name: ctx.practice.name, phone: ctx.practice.phone ?? "the office" }}
      devOutbox={isDevOutbox()}
      bookFor={
        bookPatient
          ? {
              patient: { id: bookPatient.id, chartNo: bookPatient.chartNo, firstName: bookPatient.firstName, lastName: bookPatient.lastName, birthDate: bookPatient.birthDate, phone: bookPatient.phone },
              recallTypeId: bookRecall?.id ?? null,
              recallName: bookRecall?.name ?? null,
              minutes: bookRecall?.minutes ?? null,
              treatment: sp.tx === "1",
            }
          : null
      }
    />
  );
}
