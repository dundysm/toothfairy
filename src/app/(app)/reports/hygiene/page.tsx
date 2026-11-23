import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { getContext } from "@/lib/session";
import { addDays, daysBetween, formatDate, isISODate, minToLabel } from "@/lib/dates";
import { listProviders } from "@/server/queries";
import { NoAccess } from "@/components/no-access";
import { reappointmentReport } from "@/db/reappointment";
import { groupStats, OUTCOME_LABEL, REAPPOINT_TARGET_PCT, reappointStats, type ReappointStats } from "@/lib/reappointment";
import { CONTACT_OUTCOMES } from "@/lib/recall";
import { CsvButton } from "@/components/csv-button";

export const metadata: Metadata = { title: "Hygiene reappointment" };

export default function HygieneReappointPage({ searchParams }: PageProps<"/reports/hygiene">) {
  return (
    <div className="p-6">
      <div className="mb-1 flex items-baseline gap-4">
        <Link className="text-[12.5px] text-muted hover:text-ink hover:underline print:hidden" href="/reports">← Reports</Link>
        <h1 className="text-[17px] font-semibold tracking-tight">Hygiene reappointment</h1>
      </div>
      <p className="mb-4 max-w-3xl text-[12.5px] text-muted">
        Of the hygiene visits in a period, how many patients left with their next hygiene visit already booked. A visit counts as booked before leaving when the next
        cleaning or perio maintenance visit was on the books by the end of that day, even if it was moved or cancelled later.
      </p>
      <Suspense fallback={<div className="text-muted">Loading…</div>}>
        <Report searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const pct = (n: number | null) => (n == null ? "—" : `${n}%`);
const rateTone = (n: number | null) => (n == null ? "text-muted" : n >= REAPPOINT_TARGET_PCT ? "text-accent" : n < 70 ? "text-danger" : "text-warn");

async function Report({ searchParams }: { searchParams: PageProps<"/reports/hygiene">["searchParams"] }) {
  const sp = await searchParams;
  const ctx = await getContext();
  if (!ctx.can("reports.view")) return <NoAccess role={ctx.user.role} what="reports" />;
  const to = isISODate(one(sp.to)) ? one(sp.to)! : ctx.today;
  const from = isISODate(one(sp.from)) ? one(sp.from)! : addDays(to, -29);
  const showAll = one(sp.all) === "1";
  const canBook = ctx.can("schedule.edit");

  const { visits, call, names } = await reappointmentReport(ctx.db, ctx.practiceId, from, to, ctx.today);
  const providers = await listProviders(ctx);
  const prov = new Map(providers.map((p) => [p.id, p]));
  const total = reappointStats(visits);
  const byProvider = groupStats(visits, (v) => v.providerId ?? 0).sort((a, b) => b.stats.visits - a.stats.visits);
  const byMonth = groupStats(visits, (v) => v.date.slice(0, 7)).sort((a, b) => a.key.localeCompare(b.key));
  const inOffice = visits.filter((v) => v.inOffice);
  const inOfficeUnbooked = inOffice.filter((v) => !v.next);
  const qs = (patch: Record<string, string | null>) => {
    const q = new URLSearchParams({ from, to, ...(showAll ? { all: "1" } : {}) });
    for (const [k, v] of Object.entries(patch)) if (v == null) q.delete(k); else q.set(k, v);
    return `/reports/hygiene?${q}`;
  };
  const provLabel = (id: number | null) => {
    const p = id ? prov.get(id) : null;
    return p ? `${p.firstName} ${p.lastName}` : "Unknown provider";
  };

  return (
    <div className="flex flex-col gap-4">
      <form className="flex flex-wrap items-end gap-2 print:hidden" action="/reports/hygiene">
        <div>
          <label className="label" htmlFor="from">From</label>
          <input id="from" name="from" type="date" className="input" defaultValue={from} />
        </div>
        <div>
          <label className="label" htmlFor="to">To</label>
          <input id="to" name="to" type="date" className="input" defaultValue={to} />
        </div>
        {showAll && <input type="hidden" name="all" value="1" />}
        <button className="btn">Run</button>
        <span className="ml-1 flex gap-1 pb-1.5 text-[12px]">
          {[
            ["Today", ctx.today, ctx.today],
            ["Last 30 days", addDays(ctx.today, -29), ctx.today],
            ["Last 90 days", addDays(ctx.today, -89), ctx.today],
            ["This year", `${ctx.today.slice(0, 4)}-01-01`, ctx.today],
          ].map(([label, f, t]) => (
            <Link key={label} href={qs({ from: f, to: t })} className={`rounded px-2 py-1 ${f === from && t === to ? "bg-accent-soft text-accent" : "text-muted hover:bg-line/40 hover:text-ink"}`}>
              {label}
            </Link>
          ))}
        </span>
        <span className="ml-auto pb-2 text-xs text-muted">{formatDate(from)} – {formatDate(to)}</span>
      </form>

      <div className="grid grid-cols-4 gap-3">
        <Stat label="Reappointment rate" value={pct(total.ratePct)} tone={rateTone(total.ratePct)} sub={total.visits ? `${total.reappointed} of ${total.visits} visit${total.visits === 1 ? "" : "s"} booked before leaving · target ${REAPPOINT_TARGET_PCT}%` : "No hygiene visits in range"} />
        <Stat label="Booked later" value={String(total.bookedLater)} sub={total.bookedLater ? `called back after the visit (avg ${avgDays(visits)} days later)` : "after the visit, by phone or online"} />
        <Stat label="Next visit on the books now" value={pct(total.bookedNowPct)} sub={`${total.visits - total.unbookedNow} of ${total.visits} have a next hygiene visit`} />
        <Stat label="Still to book" value={String(call.length)} tone={call.length ? "text-warn" : undefined} sub={call.length ? "patients with no next hygiene visit — list below" : "everyone seen has a next visit"} />
      </div>

      {inOffice.length > 0 && (
        <div className={`rounded-md border px-3 py-2 text-[13px] ${inOfficeUnbooked.length ? "border-warn/30 bg-warn-soft text-warn" : "border-accent/30 bg-accent-soft text-accent"}`}>
          {inOfficeUnbooked.length ? (
            <>
              <strong>{inOfficeUnbooked.length}</strong> of {inOffice.length} hygiene patient{inOffice.length === 1 ? "" : "s"} in the office now {inOfficeUnbooked.length === 1 ? "has" : "have"} no next visit booked: book before they leave.
            </>
          ) : (
            <>{inOffice.length === 1 ? "The hygiene patient in the office now already has" : `All ${inOffice.length} hygiene patients in the office now already have`} their next visit booked.</>
          )}
        </div>
      )}

      <div className="grid grid-cols-2 gap-4">
        <div className="card overflow-hidden">
          <h2 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">By provider</h2>
          <StatsTable rows={byProvider.map((g) => ({ key: String(g.key), label: <>{provLabel(g.key || null)} <span className="text-xs text-muted">{prov.get(g.key)?.abbr}</span></>, stats: g.stats }))} total={total} />
        </div>
        <div className="card overflow-hidden">
          <h2 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">By month</h2>
          <StatsTable rows={byMonth.map((g) => ({ key: g.key, label: formatDate(`${g.key}-01`, { month: "long", year: "numeric", day: undefined }), stats: g.stats }))} total={total} />
        </div>
      </div>

      <div className="card overflow-hidden">
        <div className="flex items-baseline gap-3 border-b border-line px-4 py-2.5">
          <h2 className="text-[13px] font-semibold">{showAll ? "All hygiene visits" : "Seen but not booked"}</h2>
          <p className="text-[11.5px] text-muted">
            {showAll ? "Every hygiene visit in the range and what happened to the next one." : "Each patient's latest hygiene visit in this range with no next hygiene visit booked now, longest waiting first."}
          </p>
          <span className="ml-auto">
            {showAll ? (
              <CsvButton
                name={`Hygiene visits ${from} to ${to}`}
                today={ctx.today}
                header={["Visit", "Patient", "Provider", "Outcome", "Days later booked", "Next hygiene visit", "Next visit status", "Lost booking"]}
                rows={visits.map((v) => [v.date, names[v.patientId], provLabel(v.providerId), OUTCOME_LABEL[v.outcome], v.daysToBook, v.next?.date, v.next?.status, v.lostBooking])}
              />
            ) : (
              <CsvButton
                name={`Hygiene not booked ${from} to ${to}`}
                today={ctx.today}
                header={["Chart #", "Patient", "Phone", "Patient status", "Last hygiene visit", "Provider", "What happened", "Recall", "Recall due", "Last contact", "Last outcome"]}
                rows={call.map((c) => [
                  c.chartNo,
                  c.name,
                  c.phone,
                  c.patientStatus,
                  c.date,
                  provLabel(c.providerId),
                  c.inOffice ? "In the office now" : c.lostBooking ? `Booked, then ${c.lostBooking === "broken" ? "missed" : "cancelled"}` : "Left without booking",
                  c.recall?.typeName,
                  c.recall?.due,
                  c.recall?.lastContactAt ? new Date(c.recall.lastContactAt).toISOString().slice(0, 10) : null,
                  c.recall?.lastContactOutcome ? (CONTACT_OUTCOMES[c.recall.lastContactOutcome as keyof typeof CONTACT_OUTCOMES] ?? c.recall.lastContactOutcome) : null,
                ])}
              />
            )}
          </span>
          <Link className="text-[12px] text-muted hover:text-ink hover:underline print:hidden" href={qs({ all: showAll ? null : "1" })}>
            {showAll ? "Show only patients to book" : visits.length === 1 ? "Show the visit" : `Show all ${visits.length} visits`}
          </Link>
        </div>
        {showAll ? (
          <table className="table">
            <thead>
              <tr><th>Visit</th><th>Patient</th><th>Provider</th><th>Outcome</th><th>Next hygiene visit</th></tr>
            </thead>
            <tbody>
              {visits.map((v) => (
                <tr key={`${v.patientId}-${v.date}`}>
                  <td className="whitespace-nowrap">{formatDate(v.date)}{v.inOffice && <span className="ml-1 text-[11px] text-accent">in office</span>}</td>
                  <td><Link className="hover:underline" href={`/patients/${v.patientId}`}>{names[v.patientId] ?? "?"}</Link></td>
                  <td className="text-muted">{provLabel(v.providerId)}</td>
                  <td className={v.outcome === "reappointed" ? "text-accent" : v.outcome === "not_booked" ? "text-danger" : ""}>
                    {OUTCOME_LABEL[v.outcome]}
                    {v.daysToBook != null && <span className="text-muted"> ({v.daysToBook} day{v.daysToBook === 1 ? "" : "s"} later)</span>}
                  </td>
                  <td className="whitespace-nowrap">
                    {v.next ? `${formatDate(v.next.date)}${v.next.startMin != null ? ` ${minToLabel(v.next.startMin)}` : ""}${v.next.status === "complete" ? " (done)" : ""}` : <span className="text-muted">{v.lostBooking ? `none (was ${v.lostBooking})` : "none"}</span>}
                  </td>
                </tr>
              ))}
              {!visits.length && <tr><td colSpan={5} className="py-6 text-center text-muted">No hygiene visits in range.</td></tr>}
            </tbody>
          </table>
        ) : (
          <table className="table">
            <thead>
              <tr><th>Patient</th><th>Last hygiene visit</th><th>What happened</th><th>Recall due</th><th>Last contact</th><th /></tr>
            </thead>
            <tbody>
              {call.map((c) => {
                const due = c.recall?.due ?? null;
                const bookDate = due && due > ctx.today ? due : ctx.today;
                return (
                  <tr key={c.patientId} className="align-top">
                    <td>
                      <Link className="font-medium hover:underline" href={`/patients/${c.patientId}`}>{c.name}</Link>
                      <div className="text-[11px] text-muted">#{c.chartNo}{c.phone ? ` · ${c.phone}` : ""}{c.patientStatus !== "active" ? ` · ${c.patientStatus}` : ""}</div>
                    </td>
                    <td className="whitespace-nowrap">
                      {formatDate(c.date)}
                      <div className="text-[11px] text-muted">{provLabel(c.providerId)} · {daysBetween(c.date, ctx.today)} days ago</div>
                    </td>
                    <td className="text-[12.5px]">
                      {c.inOffice ? <span className="font-medium text-warn">In the office now</span> : c.lostBooking ? <span className="text-danger">Booked, then {c.lostBooking === "broken" ? "missed" : "cancelled"}</span> : <span className="text-danger">Left without booking</span>}
                    </td>
                    <td className="whitespace-nowrap">
                      {c.recall ? (
                        <>
                          <span className={due && due < ctx.today ? "text-danger" : ""}>{formatDate(c.recall.due)}</span>
                          <div className="text-[11px] text-muted">{c.recall.typeName}</div>
                        </>
                      ) : (
                        <span className="text-muted">Not on recall</span>
                      )}
                    </td>
                    <td className="text-[12px]">
                      {c.recall?.lastContactAt ? (
                        <>
                          {new Date(c.recall.lastContactAt).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: ctx.practice.timezone })}
                          {c.recall.lastContactOutcome && <span className="text-muted"> · {CONTACT_OUTCOMES[c.recall.lastContactOutcome as keyof typeof CONTACT_OUTCOMES] ?? c.recall.lastContactOutcome}</span>}
                          {c.recall.attempts90 > 1 && <div className="text-[11px] text-muted">{c.recall.attempts90} tries in 90 days</div>}
                        </>
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap text-right print:hidden">
                      {canBook && c.recall && (
                        <>
                          <Link className="btn btn-sm" href={`/schedule?date=${bookDate}&book=${c.patientId}&recall=${c.recall.recallTypeId}`}>Book</Link>{" "}
                          <Link className="btn btn-sm" href={`/schedule?date=${bookDate}&find=1&book=${c.patientId}&recall=${c.recall.recallTypeId}`}>Find time</Link>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
              {!call.length && <tr><td colSpan={6} className="py-6 text-center text-muted">{visits.length ? "Everyone seen in this range has a next hygiene visit booked." : "No hygiene visits in range."}</td></tr>}
            </tbody>
          </table>
        )}
        {!showAll && call.length > 0 && (
          <p className="border-t border-line px-4 py-2 text-[11.5px] text-muted">
            Log calls and send messages for these patients from <Link className="underline" href="/recall">Recall &amp; lists → Recall list</Link>.
          </p>
        )}
      </div>
    </div>
  );
}

function avgDays(visits: { daysToBook: number | null }[]) {
  const d = visits.map((v) => v.daysToBook).filter((x): x is number => x != null);
  return d.length ? Math.round(d.reduce((a, b) => a + b, 0) / d.length) : 0;
}

function StatsTable({ rows, total }: { rows: { key: string; label: React.ReactNode; stats: ReappointStats }[]; total: ReappointStats }) {
  return (
    <table className="table">
      <thead>
        <tr>
          <th />
          <th className="text-right">Visits</th>
          <th className="text-right">Booked before leaving</th>
          <th className="text-right">Booked later</th>
          <th className="text-right">Not booked</th>
          <th className="text-right">Rate</th>
        </tr>
      </thead>
      <tbody className="tabular-nums">
        {rows.map((r) => (
          <tr key={r.key}>
            <td>{r.label}</td>
            <td className="text-right">{r.stats.visits}</td>
            <td className="text-right">{r.stats.reappointed}</td>
            <td className="text-right">{r.stats.bookedLater}</td>
            <td className="text-right">{r.stats.notBooked}</td>
            <td className={`text-right font-medium ${rateTone(r.stats.ratePct)}`}>{pct(r.stats.ratePct)}</td>
          </tr>
        ))}
        {rows.length > 1 && (
          <tr className="font-semibold">
            <td>Total</td>
            <td className="text-right">{total.visits}</td>
            <td className="text-right">{total.reappointed}</td>
            <td className="text-right">{total.bookedLater}</td>
            <td className="text-right">{total.notBooked}</td>
            <td className={`text-right ${rateTone(total.ratePct)}`}>{pct(total.ratePct)}</td>
          </tr>
        )}
        {!rows.length && <tr><td colSpan={6} className="py-6 text-center text-muted">No hygiene visits in range.</td></tr>}
      </tbody>
    </table>
  );
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div className="card px-4 py-3">
      <div className="text-xs text-muted">{label}</div>
      <div className={`mt-0.5 text-[20px] font-semibold tabular-nums tracking-tight ${tone ?? ""}`}>{value}</div>
      {sub && <div className="text-[11px] text-muted">{sub}</div>}
    </div>
  );
}
