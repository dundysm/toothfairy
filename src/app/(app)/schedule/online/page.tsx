import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { formatDate, minToLabel } from "@/lib/dates";
import { getContext } from "@/lib/session";
import { recentOnlineBookings } from "@/server/booking";
import { DecisionButtons } from "./decision-buttons";

export const metadata: Metadata = { title: "Online bookings" };

export default function OnlineBookingsPage() {
  return (
    <div className="p-6">
      <Link href="/schedule" className="text-xs text-muted hover:underline">← Schedule</Link>
      <h1 className="mt-1 text-[17px] font-semibold tracking-tight">Online bookings</h1>
      <Suspense fallback={<div className="mt-3 text-muted">Loading…</div>}>
        <Bookings />
      </Suspense>
    </div>
  );
}

const STATUS: Record<string, string> = { booked: "bg-accent-soft text-accent", pending: "bg-warn-soft text-warn", declined: "bg-slate-100 text-slate-500", cancelled: "bg-slate-100 text-slate-500" };
const MATCH: Record<string, string> = { existing: "Existing patient", returning: "Said new — matched a chart", created: "New patient", unmatched: "Said existing — no chart matched", ambiguous: "Several charts matched" };

async function Bookings() {
  const ctx = await getContext();
  if (!ctx.can("schedule.view")) return <NoAccess role={ctx.user.role} what="online bookings" />;
  const rows = await recentOnlineBookings(ctx);
  const attention = rows.filter((r) => (r.status === "pending" || (r.needsReview && r.status === "booked")) && r.date && r.date >= ctx.today);
  const fmt = (iso: string) => new Date(iso).toLocaleString("en-US", { timeZone: ctx.practice.timezone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const table = (list: typeof rows, empty: string) => (
    <table className="table">
      <thead>
        <tr><th>Booked</th><th>Patient</th><th>Visit</th><th>When</th><th>Status</th><th /></tr>
      </thead>
      <tbody>
        {list.map((r) => (
          <tr key={r.id} className="align-top">
            <td className="text-[12px] whitespace-nowrap">{fmt(r.createdAt)}</td>
            <td>
              {r.patientId ? <Link className="font-medium hover:underline" href={`/patients/${r.patientId}?tab=appointments`}>{r.firstName} {r.lastName}</Link> : `${r.firstName} ${r.lastName}`}
              <div className={`text-[11px] ${r.needsReview ? "text-warn" : "text-muted"}`}>{MATCH[r.match]}{r.needsReview ? " · check" : ""}</div>
              {r.notes && <div className="max-w-64 text-[11px] text-muted">“{r.notes}”</div>}
            </td>
            <td className="text-[12px]">{r.typeName}</td>
            <td className="text-[12px] whitespace-nowrap">{r.date ? <Link className="hover:underline" href={`/schedule?date=${r.date}`}>{formatDate(r.date)} {minToLabel(r.startMin ?? 0)}</Link> : "—"}</td>
            <td>
              <span className={`chip ${STATUS[r.status]}`}>{r.status === "pending" ? "Waiting for approval" : r.status[0].toUpperCase() + r.status.slice(1)}</span>
              {r.declineReason && <div className="mt-0.5 text-[11px] text-muted">{r.declineReason}</div>}
            </td>
            <td className="text-right">{ctx.can("schedule.edit") && <DecisionButtons id={r.id} pending={r.status === "pending"} needsReview={r.needsReview && r.status === "booked"} />}</td>
          </tr>
        ))}
        {!list.length && <tr><td colSpan={6} className="py-6 text-center text-muted">{empty}</td></tr>}
      </tbody>
    </table>
  );
  return (
    <div className="mt-4 flex max-w-5xl flex-col gap-4">
      {!ctx.practice.bookingEnabled && (
        <p className="rounded-md border border-line bg-panel px-3 py-2 text-[13px] text-muted">
          Online booking is off.{ctx.can("practice.manage") ? <> Turn it on in <Link className="text-accent underline" href="/settings">Practice settings</Link>.</> : " The practice owner can turn it on."}
        </p>
      )}
      <section className="card overflow-x-auto">
        <h2 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Needs attention ({attention.length})</h2>
        {table(attention, "Nothing to review.")}
      </section>
      <section className="card overflow-x-auto">
        <h2 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">All recent</h2>
        {table(rows, "No online bookings yet.")}
      </section>
    </div>
  );
}
