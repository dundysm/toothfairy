"use client";

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { asapFitsAt, moveToOpening, type AsapFitView } from "@/app/followup-actions";
import { LogContactDialog, MessageDialog, type ContactAbout, type ContactPatient } from "@/components/contact-dialogs";
import { prefsLabel, providerForPatients } from "@/lib/asap";
import { daysBetween, formatDate, minToLabel } from "@/lib/dates";
import { FOLLOWUP_TEMPLATES } from "@/lib/recall";

type Named = { id: number; name: string };
type Prov = { id: number; abbr: string; name: string; kind?: string };

const asContact = (f: AsapFitView): ContactPatient => ({ id: f.patientId, name: f.name, firstName: f.firstName, phone: f.phone, email: f.email, textOk: f.textOk, emailOk: f.emailOk });

/**
 * Fill a free time from the ASAP list: shows who could take it (their own
 * provider first, longest-waiting next), lets staff text the offer or log the
 * call, and moves the visit in one click.
 */
export function FillOpeningDialog(props: {
  slot: { date: string; operatoryId: number; startMin: number };
  operatories: Named[];
  providers: Prov[];
  practice: { name: string; phone: string };
  devOutbox: boolean;
  today: string;
  intro?: string;
  onClose: () => void;
}) {
  const { slot, operatories, providers, practice, onClose } = props;
  const [data, setData] = useState<Awaited<ReturnType<typeof asapFitsAt>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [moved, setMoved] = useState<AsapFitView | null>(null);
  const [contact, setContact] = useState<{ kind: "log" | "message"; fit: AsapFitView } | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    let live = true;
    // once per opening: after a move the time is taken, and the "moved" note should stay
    asapFitsAt({ date: slot.date, operatoryId: slot.operatoryId, startMin: slot.startMin }).then((r) => live && setData(r));
    return () => {
      live = false;
    };
  }, [slot.date, slot.operatoryId, slot.startMin]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !contact && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, contact]);

  const prov = (id: number) => providers.find((p) => p.id === id);
  const chair = operatories.find((o) => o.id === slot.operatoryId)?.name ?? "?";
  const o = data?.opening;
  const about = (f: AsapFitView): ContactAbout => ({
    topic: "asap",
    label: `earlier time ${formatDate(slot.date, { weekday: "short", month: "short", day: "numeric", year: undefined })} ${minToLabel(slot.startMin)}`,
    appointmentId: f.appointmentId,
    vars: { date: formatDate(slot.date, { weekday: "short", month: "short", day: "numeric", year: undefined }), time: minToLabel(slot.startMin), provider: providerForPatients(prov(f.providerId)) },
  });

  function move(f: AsapFitView) {
    start(async () => {
      const r = await moveToOpening({ appointmentId: f.appointmentId, date: slot.date, operatoryId: slot.operatoryId, startMin: slot.startMin, providerId: f.providerId });
      if (r.ok) setMoved(f);
      else setError(r.error);
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 pt-16" onMouseDown={onClose}>
      <div onMouseDown={(e) => e.stopPropagation()} className="card max-h-[80vh] w-[620px] overflow-auto p-5 shadow-xl">
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-[15px] font-semibold">Fill from the ASAP list</h2>
            <p className="text-xs text-muted">
              {props.intro ? `${props.intro} ` : ""}
              {o ? `${chair} is free ${formatDate(slot.date, { weekday: "short", month: "short", day: "numeric", year: undefined })}, ${minToLabel(o.start)}–${minToLabel(o.end)} (${o.end - o.start} min).` : data ? "" : "Looking…"}
            </p>
          </div>
          <button className="text-muted hover:text-ink" onClick={onClose} aria-label="Close">✕</button>
        </div>

        {moved ? (
          <div className="mt-4 rounded-md border border-accent/30 bg-accent-soft px-3 py-2.5 text-[13px] text-accent">
            Moved <strong>{moved.name}</strong> to {minToLabel(slot.startMin)} with {prov(moved.providerId)?.name} and took them off the ASAP list. Let them know{moved.phone ? ` — ${moved.phone}` : ""}.
            <div className="mt-2 flex gap-2">
              <button className="btn btn-sm" onClick={() => setContact({ kind: "message", fit: moved })}>Text or email them</button>
              <button className="btn btn-sm" onClick={() => setContact({ kind: "log", fit: moved })}>Log the call</button>
              <button className="btn btn-primary btn-sm ml-auto" onClick={onClose}>Done</button>
            </div>
          </div>
        ) : data && !o ? (
          <p className="mt-4 text-[13px] text-muted">That time isn&apos;t free (the chair is booked, or the office is closed).</p>
        ) : data && !data.fits.length ? (
          <p className="mt-4 text-[13px] text-muted">
            Nobody on the <Link className="underline" href="/recall/asap">ASAP list</Link> fits this time (length, their days and times, or their provider&apos;s hours).
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-line">
            {(data?.fits ?? []).map((f) => (
              <li key={f.appointmentId} className="flex items-start gap-3 py-2.5 text-[13px]">
                <div className="min-w-0 flex-1">
                  <div className="font-medium">
                    <Link className="hover:underline" href={`/patients/${f.patientId}`}>{f.name}</Link>
                    {f.phone && <span className="ml-2 font-normal text-muted">{f.phone}</span>}
                  </div>
                  <div className="text-xs text-muted">
                    Booked {formatDate(f.date, { weekday: "short", month: "short", day: "numeric", year: undefined })} {minToLabel(f.startMin)} · {f.durationMin} min · {f.reason ?? "—"} · {f.currentProviderAbbr}
                  </div>
                  <div className="text-xs text-muted">
                    Can come: {prefsLabel(f.prefs, minToLabel)}
                    {f.since ? ` · waiting ${Math.max(0, daysBetween(f.since.slice(0, 10), props.today))} days` : ""}
                    {f.note ? ` · “${f.note}”` : ""}
                  </div>
                  {!f.sameProvider && <div className="text-xs text-warn">Their provider isn&apos;t free then — would be with {prov(f.providerId)?.name}.</div>}
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <button className="btn btn-primary btn-sm" disabled={pending} onClick={() => move(f)}>Move here</button>
                  <div className="flex gap-2 text-xs">
                    <button className="text-accent underline" onClick={() => setContact({ kind: "message", fit: f })}>Text offer</button>
                    <button className="text-accent underline" onClick={() => setContact({ kind: "log", fit: f })}>Log call</button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        {error && <p className="mt-3 text-[13px] text-danger">{error}</p>}
      </div>

      {contact?.kind === "log" && (
        <div onMouseDown={(e) => e.stopPropagation()}>
          <LogContactDialog patient={asContact(contact.fit)} recall={null} about={about(contact.fit)} onClose={() => setContact(null)} />
        </div>
      )}
      {contact?.kind === "message" && (
        <div onMouseDown={(e) => e.stopPropagation()}>
          <MessageDialog patient={asContact(contact.fit)} recall={null} about={about(contact.fit)} templates={FOLLOWUP_TEMPLATES.asap} practice={practice} devOutbox={props.devOutbox} onClose={() => setContact(null)} />
        </div>
      )}
    </div>
  );
}
