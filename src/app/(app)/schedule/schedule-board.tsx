"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { moveAppointment, setAppointmentStatus } from "@/app/actions";
import type { DayAppointment } from "@/server/queries";
import { addDays, formatDate, minToLabel } from "@/lib/dates";
import { APPT_STATUS, NEXT_STATUS } from "@/lib/status";
import { BookDialog, type BookPatient } from "./book-dialog";
import { decideOnlineBooking } from "@/app/booking-actions";
import type { BookingSummary } from "@/server/booking";

type Op = { id: number; name: string };
export type Prov = { id: number; abbr: string; name: string; kind: string; color: string };

const ROW_PX = 16; // height of one slot

export function ScheduleBoard(props: {
  date: string;
  today: string;
  location: { name: string; opensMin: number; closesMin: number; slotMin: number };
  operatories: Op[];
  providers: Prov[];
  appointments: DayAppointment[];
  canEdit: boolean;
  recallTypes: { id: number; name: string }[];
  reminders: Record<number, { channel: string; direction: string; purpose: string; status: string; at: string; transport: string | null }[]>;
  timezone: string;
  online: Record<number, BookingSummary>;
  toReview: number;
  bookFor: { patient: BookPatient; recallTypeId: number | null; recallName: string | null; minutes: number | null } | null;
}) {
  const { date, today, location, operatories, providers, appointments, canEdit, recallTypes, reminders, timezone, bookFor, online, toReview } = props;
  const router = useRouter();
  const [pending, start] = useTransition();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [booking, setBooking] = useState<{ operatoryId: number; startMin: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragId, setDragId] = useState<number | null>(null);

  const { opensMin, closesMin, slotMin } = location;
  const slots = useMemo(() => {
    const out: number[] = [];
    for (let m = opensMin; m < closesMin; m += slotMin) out.push(m);
    return out;
  }, [opensMin, closesMin, slotMin]);

  const selected = appointments.find((a) => a.id === selectedId) ?? null;
  const byOp = useMemo(() => {
    const m = new Map<number, DayAppointment[]>();
    for (const a of appointments) m.set(a.operatoryId, [...(m.get(a.operatoryId) ?? []), a]);
    return m;
  }, [appointments]);

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const a of appointments) c[a.status] = (c[a.status] ?? 0) + 1;
    return c;
  }, [appointments]);

  // keep the "booking for" banner while paging through days
  const bookQs = bookFor ? `&book=${bookFor.patient.id}${bookFor.recallTypeId ? `&recall=${bookFor.recallTypeId}` : ""}` : "";
  const go = (d: string) => router.push(`/schedule?date=${d}${bookQs}`);
  const endBooking = () => router.replace(`/schedule?date=${date}`);

  function onDrop(operatoryId: number, startMin: number) {
    if (dragId == null) return;
    const id = dragId;
    setDragId(null);
    start(async () => {
      const r = await moveAppointment({ id, operatoryId, startMin, date });
      setError(r.ok ? null : r.error);
    });
  }

  function changeStatus(id: number, status: string) {
    start(async () => {
      const r = await setAppointmentStatus(id, status);
      setError(r.ok ? null : r.error);
    });
  }

  const dow = new Date(date + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });

  return (
    <div className="flex h-full flex-col">
      {/* header */}
      <header className="flex flex-wrap items-center gap-3 border-b border-line bg-panel px-5 py-3">
        <div className="mr-2">
          <h1 className="text-[17px] font-semibold tracking-tight">{dow}, {formatDate(date)}</h1>
          <p className="text-xs text-muted">{location.name} · {appointments.length} appointments</p>
        </div>
        <div className="flex items-center gap-1">
          <button className="btn btn-sm" onClick={() => go(addDays(date, -1))} aria-label="Previous day">←</button>
          <button className="btn btn-sm" onClick={() => go(today)} disabled={date === today}>Today</button>
          <button className="btn btn-sm" onClick={() => go(addDays(date, 1))} aria-label="Next day">→</button>
          <input type="date" className="input ml-1 w-36 py-1" value={date} onChange={(e) => e.target.value && go(e.target.value)} />
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {toReview > 0 && (
            <Link href="/schedule/online" className="chip bg-warn-soft text-warn hover:underline">{toReview} online booking{toReview === 1 ? "" : "s"} to review</Link>
          )}
          {Object.entries(APPT_STATUS)
            .filter(([k]) => counts[k])
            .map(([k, v]) => (
              <span key={k} className={`chip ${v.cls}`}>{v.label} {counts[k]}</span>
            ))}
        </div>
      </header>

      {bookFor && (
        <div className="mx-5 mt-3 flex flex-wrap items-center gap-2 rounded-md border border-accent/30 bg-accent-soft px-3 py-2 text-[13px] text-accent">
          <span>
            Booking <strong>{bookFor.patient.firstName} {bookFor.patient.lastName}</strong>
            {bookFor.recallName ? <> for <strong>{bookFor.recallName}</strong>{bookFor.minutes ? ` (${bookFor.minutes} min)` : ""}</> : null}. Click an open slot{bookFor.recallName ? " in a hygiene chair" : ""}; use ← → to look at other days.
          </span>
          <button className="ml-auto underline" onClick={endBooking}>Stop booking</button>
        </div>
      )}

      {error && (
        <div className="mx-5 mt-3 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-[13px] text-danger">
          {error} <button className="ml-2 underline" onClick={() => setError(null)}>dismiss</button>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        {/* grid */}
        <div className={`min-w-0 flex-1 overflow-auto p-4 ${pending ? "opacity-70" : ""}`}>
          <div className="card overflow-hidden">
            <div className="grid" style={{ gridTemplateColumns: `64px repeat(${operatories.length}, minmax(150px, 1fr))` }}>
              {/* column heads */}
              <div className="sticky top-0 z-20 border-b border-line bg-panel" />
              {operatories.map((op) => (
                <div key={op.id} className="sticky top-0 z-20 border-b border-l border-line bg-panel px-3 py-2 text-xs font-semibold text-ink">
                  {op.name}
                </div>
              ))}

              {/* time gutter */}
              <div className="relative">
                {slots.map((m) => (
                  <div key={m} style={{ height: ROW_PX }} className={`pr-2 text-right text-[10px] leading-none text-muted ${m % 60 === 0 ? "border-t border-line pt-0.5" : ""}`}>
                    {m % 60 === 0 ? minToLabel(m) : ""}
                  </div>
                ))}
              </div>

              {/* operatory columns */}
              {operatories.map((op) => (
                <div key={op.id} className="relative border-l border-line">
                  {slots.map((m) => (
                    <div
                      key={m}
                      style={{ height: ROW_PX }}
                      className={`${canEdit ? "cursor-pointer hover:bg-accent-soft" : ""} ${m % 60 === 0 ? "border-t border-line" : m % 30 === 0 ? "border-t border-dashed border-line/70" : ""}`}
                      onClick={() => canEdit && setBooking({ operatoryId: op.id, startMin: m })}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={() => onDrop(op.id, m)}
                      title={`Book ${op.name} at ${minToLabel(m)}`}
                    />
                  ))}
                  {(byOp.get(op.id) ?? []).map((a) => {
                    const top = ((a.startMin - opensMin) / slotMin) * ROW_PX;
                    const height = Math.max((a.durationMin / slotMin) * ROW_PX - 2, ROW_PX - 2);
                    const st = APPT_STATUS[a.status];
                    const dim = a.status === "broken" || a.status === "complete";
                    return (
                      <button
                        key={a.id}
                        draggable={canEdit}
                        onDragStart={() => setDragId(a.id)}
                        onDragEnd={() => setDragId(null)}
                        onClick={() => setSelectedId(a.id)}
                        className={`absolute right-1 left-1 flex flex-col justify-start overflow-hidden rounded-md border text-left shadow-sm transition ${st.bar} ${
                          selectedId === a.id ? "border-ink ring-2 ring-ink/20" : "border-line"
                        } ${dim ? "opacity-60" : ""} ${dragId === a.id ? "opacity-40" : ""} ${a.pendingApproval ? "border-dashed border-warn" : ""}`}
                        style={{ top: top + 1, height, borderLeft: `4px solid ${a.providerColor}` }}
                      >
                        <div className="px-1.5 py-0.5 text-[11px] leading-tight">
                          <div className="flex items-center gap-1 font-semibold text-ink">
                            {a.medicalAlerts && <span className="text-danger" title={a.medicalAlerts}>⚕</span>}
                            <span className={`truncate ${a.status === "broken" ? "line-through" : ""}`}>{a.patientName}</span>
                            {a.source === "online" && <span className={`ml-auto shrink-0 rounded px-1 text-[9px] font-semibold ${a.pendingApproval ? "bg-warn text-white" : "bg-accent-soft text-accent"}`} title={a.pendingApproval ? "Online request: waiting for approval" : "Booked online"}>{a.pendingApproval ? "REQUEST" : "ONLINE"}</span>}
                          </div>
                          {height > 30 && (
                            <div className="truncate text-muted">
                              {minToLabel(a.startMin)} · {a.reason ?? "—"}
                            </div>
                          )}
                          {height > 46 && (
                            <div className="mt-0.5 flex items-center gap-1">
                              <span className={`chip px-1.5 py-0 text-[10px] ${st.cls}`}>{st.label}</span>
                              <span className="text-[10px] text-muted">{a.providerAbbr}</span>
                            </div>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
          <p className="mt-2 text-xs text-muted">{canEdit ? "Click an empty slot to book. Drag an appointment to move it." : "View only — your role can't change the schedule."}</p>
        </div>

        {/* side panel */}
        {selected && (
          <aside className="w-80 shrink-0 overflow-auto border-l border-line bg-panel p-4">
            <div className="flex items-start justify-between">
              <div>
                <Link href={`/patients/${selected.patientId}`} className="text-[15px] font-semibold hover:underline">
                  {selected.patientName}
                </Link>
                <div className="text-xs text-muted">Chart #{selected.chartNo}</div>
              </div>
              <button className="text-muted hover:text-ink" onClick={() => setSelectedId(null)} aria-label="Close">✕</button>
            </div>
            {selected.medicalAlerts && (
              <div className="mt-3 rounded-md bg-danger-soft px-2.5 py-1.5 text-xs font-medium text-danger">⚕ {selected.medicalAlerts}</div>
            )}
            <dl className="mt-4 grid grid-cols-[90px_1fr] gap-y-1.5 text-[13px]">
              <dt className="text-muted">Time</dt>
              <dd>{minToLabel(selected.startMin)} – {minToLabel(selected.startMin + selected.durationMin)}</dd>
              <dt className="text-muted">Chair</dt>
              <dd>{operatories.find((o) => o.id === selected.operatoryId)?.name}</dd>
              <dt className="text-muted">Provider</dt>
              <dd>{providers.find((p) => p.id === selected.providerId)?.name}</dd>
              <dt className="text-muted">Reason</dt>
              <dd>{selected.reason ?? "—"}</dd>
              <dt className="text-muted">Status</dt>
              <dd><span className={`chip ${APPT_STATUS[selected.status].cls}`}>{APPT_STATUS[selected.status].label}</span></dd>
            </dl>
            <div className="mt-4">
              <div className="label">Move to</div>
              <div className="flex flex-wrap gap-1.5">
                {(canEdit ? (NEXT_STATUS[selected.status] ?? []) : []).map((st) => (
                  <button
                    key={st}
                    className={`btn btn-sm ${st === "broken" || st === "cancelled" ? "btn-danger" : ""}`}
                    disabled={pending}
                    onClick={() => changeStatus(selected.id, st)}
                  >
                    {APPT_STATUS[st].label}
                  </button>
                ))}
              </div>
            </div>
            {online[selected.id] && <OnlinePanel b={online[selected.id]} pending={selected.pendingApproval} canEdit={canEdit} onError={setError} />}
            <div className="mt-4">
              <div className="label">Reminders</div>
              {(reminders[selected.id] ?? []).length ? (
                <ul className="space-y-1 text-[12px]">
                  {reminders[selected.id].map((m, i) => (
                    <li key={i} className="flex gap-1.5">
                      <span className="text-muted">{new Date(m.at).toLocaleString("en-US", { timeZone: timezone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
                      <span>
                        {m.direction === "in" ? (m.purpose === "confirmation" ? "Patient replied by link" : "Patient confirmed by link") : `${m.channel === "sms" ? "Text" : m.channel === "email" ? "Email" : m.channel} ${m.purpose === "confirmation" ? "booking confirmation" : "reminder"}`}
                        {m.status === "failed" ? <span className="text-danger"> · failed</span> : m.transport === "dev-outbox" ? <span className="text-muted"> · dev outbox</span> : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[12px] text-muted">None sent yet.</p>
              )}
            </div>
            <div className="mt-5 flex gap-2">
              <Link className="btn btn-primary btn-sm" href={`/patients/${selected.patientId}?tab=chart`}>Open chart</Link>
              <Link className="btn btn-sm" href={`/patients/${selected.patientId}?tab=ledger`}>Ledger</Link>
            </div>
          </aside>
        )}
      </div>

      {booking && (
        <BookDialog
          date={date}
          operatory={operatories.find((o) => o.id === booking.operatoryId)!}
          startMin={booking.startMin}
          slotMin={slotMin}
          opensMin={opensMin}
          closesMin={closesMin}
          providers={providers}
          recallTypes={recallTypes}
          preset={bookFor ? { patient: bookFor.patient, recallTypeId: bookFor.recallTypeId } : null}
          onClose={() => setBooking(null)}
          onBooked={bookFor ? endBooking : undefined}
        />
      )}
    </div>
  );
}

const MATCH: Record<string, string> = {
  existing: "Matched to their chart",
  returning: "Said they're new, but matched an existing chart",
  created: "New patient — chart created from what they typed",
  unmatched: "Said they're a patient, but no chart matched — new chart created",
  ambiguous: "More than one chart matched — new chart created, check for a duplicate",
};

function OnlinePanel({ b, pending, canEdit, onError }: { b: BookingSummary; pending: boolean; canEdit: boolean; onError: (e: string | null) => void }) {
  const [busy, start] = useTransition();
  const act = (decision: "approve" | "decline" | "reviewed") => {
    const reason = decision === "decline" ? window.prompt("Decline this request? Optional note for the record:", "") : "";
    if (reason === null) return;
    start(async () => {
      const r = await decideOnlineBooking(b.id, decision, reason ?? undefined);
      onError(r.ok ? null : r.error);
    });
  };
  return (
    <div className={`mt-4 rounded-md border p-2.5 text-[12px] ${pending || b.needsReview ? "border-warn/40 bg-warn-soft/40" : "border-line"}`}>
      <div className="flex items-center gap-1.5 font-semibold">
        <span>{pending ? "Online request" : "Booked online"}</span>
        <span className="font-normal text-muted">· {b.typeName}</span>
      </div>
      <div className="mt-1 text-muted">{MATCH[b.match] ?? b.match}</div>
      <dl className="mt-1.5 grid grid-cols-[64px_1fr] gap-y-0.5">
        <dt className="text-muted">Typed</dt>
        <dd>{b.firstName} {b.lastName}, born {b.birthDate}</dd>
        {(b.phone || b.email) && (<><dt className="text-muted">Contact</dt><dd>{[b.phone, b.email].filter(Boolean).join(" · ")}</dd></>)}
        {b.insuranceCarrier && (<><dt className="text-muted">Insurance</dt><dd>{b.insuranceCarrier}{b.insuranceMemberId ? ` · ${b.insuranceMemberId}` : ""}</dd></>)}
        {b.notes && (<><dt className="text-muted">Note</dt><dd>{b.notes}</dd></>)}
      </dl>
      {canEdit && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {pending && <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => act("approve")}>Approve</button>}
          {pending && <button className="btn btn-danger btn-sm" disabled={busy} onClick={() => act("decline")}>Decline</button>}
          {!pending && b.needsReview && <button className="btn btn-sm" disabled={busy} onClick={() => act("reviewed")}>Checked — clear flag</button>}
        </div>
      )}
    </div>
  );
}
