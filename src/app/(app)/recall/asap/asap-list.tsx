"use client";

import Link from "next/link";
import { Fragment, useEffect, useState, useTransition } from "react";
import { earlierTimes, moveToOpening, setAsap } from "@/app/followup-actions";
import { LogContactDialog, MessageDialog, type ContactAbout, type ContactPatient } from "@/components/contact-dialogs";
import type { AsapRow } from "@/db/followup";
import { prefsLabel, providerForPatients } from "@/lib/asap";
import { daysBetween, formatDate, minToLabel } from "@/lib/dates";
import { CONTACT_OUTCOMES, FOLLOWUP_TEMPLATES } from "@/lib/recall";

type Named = { id: number; name: string };
type Prov = { id: number; abbr: string; name: string; kind: string };
type Time = { date: string; startMin: number; operatoryId: number; providerId: number };

const short = (d: string) => formatDate(d, { weekday: "short", month: "short", day: "numeric", year: undefined });

export function AsapListView(props: { rows: AsapRow[]; today: string; initialOpen: number | null; providers: Prov[]; operatories: Named[]; practice: { name: string; phone: string }; devOutbox: boolean; canEdit: boolean }) {
  const { rows, today, providers, operatories, practice, canEdit } = props;
  const [openId, setOpenId] = useState<number | null>(props.initialOpen);
  const [dialog, setDialog] = useState<{ kind: "log" | "message"; row: AsapRow; time?: Time } | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const prov = (id: number) => providers.find((p) => p.id === id);
  const asPatient = (r: AsapRow): ContactPatient => ({ id: r.patientId, name: r.name, firstName: r.firstName, phone: r.phone, email: r.email, textOk: r.textOk, emailOk: r.emailOk });
  const about = (r: AsapRow, t?: Time): ContactAbout => ({
    topic: "asap",
    label: t ? `earlier time ${short(t.date)} ${minToLabel(t.startMin)}` : "an earlier time",
    appointmentId: r.id,
    vars: { date: t ? short(t.date) : undefined, time: t ? minToLabel(t.startMin) : undefined, provider: providerForPatients(prov(t?.providerId ?? r.providerId)) },
  });

  function take(r: AsapRow, t: Time) {
    if (!window.confirm(`Move ${r.name} from ${short(r.date)} ${minToLabel(r.startMin)} to ${short(t.date)} ${minToLabel(t.startMin)}?`)) return;
    start(async () => {
      const res = await moveToOpening({ appointmentId: r.id, ...t });
      setNotice(res.ok ? { ok: true, text: `Moved ${r.name} to ${short(t.date)} at ${minToLabel(t.startMin)} and took them off the list. Let them know${r.phone ? ` — ${r.phone}` : ""}.` } : { ok: false, text: res.error });
      if (res.ok) setOpenId(null);
    });
  }
  function remove(r: AsapRow) {
    start(async () => {
      const res = await setAsap(r.id, false, null, null);
      setNotice(res.ok ? { ok: true, text: `Took ${r.name} off the ASAP list. Their visit on ${short(r.date)} stays.` } : { ok: false, text: res.error });
    });
  }

  return (
    <div className="p-6">
      <p className="text-[13px] text-muted">
        Patients who would come in sooner if a time opens up. Add someone from their appointment on the schedule. When a visit is cancelled or broken, the schedule offers the freed time to whoever fits here.
      </p>
      {notice && (
        <div className={`mt-3 rounded-md border px-3 py-2 text-[13px] ${notice.ok ? "border-accent/30 bg-accent-soft text-accent" : "border-danger/30 bg-danger-soft text-danger"}`}>
          {notice.text} <button className="ml-2 underline" onClick={() => setNotice(null)}>dismiss</button>
        </div>
      )}
      <div className="card mt-3 overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th>Patient</th>
              <th>Booked for</th>
              <th>Can come</th>
              <th>Waiting</th>
              <th>Last offer</th>
              {canEdit && <th />}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <Fragment key={r.id}>
                <tr className="align-top">
                  <td>
                    <Link className="font-medium hover:underline" href={`/patients/${r.patientId}?tab=appointments`}>{r.name}</Link>
                    <div className="text-[11px] text-muted">#{r.chartNo}{r.phone ? ` · ${r.phone}` : ""}</div>
                  </td>
                  <td className="text-[12.5px]">
                    <Link className="hover:underline" href={`/schedule?date=${r.date}&appt=${r.id}`}>{short(r.date)} {minToLabel(r.startMin)}</Link>
                    <div className="text-[11px] text-muted">{r.durationMin} min · {r.reason ?? "—"} · {r.providerAbbr}</div>
                  </td>
                  <td className="text-[12.5px]">
                    {prefsLabel(r.prefs, minToLabel)}
                    {r.note && <div className="text-[11px] text-muted">“{r.note}”</div>}
                  </td>
                  <td className="text-[12.5px] whitespace-nowrap">{r.since ? `${Math.max(0, daysBetween(r.since.slice(0, 10), today))} days` : "—"}</td>
                  <td className="text-[12px]">
                    {r.lastOffer ? (
                      <>
                        {formatDate(r.lastOffer.at.slice(0, 10), { month: "short", day: "numeric", year: undefined })}
                        <div className="text-[11px] text-muted">
                          {r.lastOffer.channel === "sms" ? "Text" : r.lastOffer.channel === "phone" ? "Call" : r.lastOffer.channel}
                          {r.lastOffer.outcome ? ` · ${CONTACT_OUTCOMES[r.lastOffer.outcome as keyof typeof CONTACT_OUTCOMES] ?? r.lastOffer.outcome}` : ""}
                        </div>
                      </>
                    ) : (
                      <span className="text-muted">None</span>
                    )}
                  </td>
                  {canEdit && (
                    <td className="whitespace-nowrap">
                      <div className="flex justify-end gap-1.5">
                        <button className={`btn btn-sm ${openId === r.id ? "btn-primary" : ""}`} onClick={() => setOpenId(openId === r.id ? null : r.id)}>Earlier times</button>
                        <button className="btn btn-sm" onClick={() => setDialog({ kind: "log", row: r })}>Log call</button>
                        <button className="text-xs text-muted underline" disabled={pending} onClick={() => remove(r)}>remove</button>
                      </div>
                    </td>
                  )}
                </tr>
                {openId === r.id && (
                  <tr>
                    <td colSpan={canEdit ? 6 : 5} className="bg-bg/60">
                      <EarlierTimes
                        row={r}
                        operatories={operatories}
                        providers={providers}
                        busy={pending}
                        onTake={(t) => take(r, t)}
                        onOffer={(t) => setDialog({ kind: "message", row: r, time: t })}
                      />
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
            {!rows.length && (
              <tr>
                <td colSpan={canEdit ? 6 : 5} className="py-8 text-center text-muted">Nobody is on the ASAP list.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {dialog?.kind === "log" && <LogContactDialog patient={asPatient(dialog.row)} recall={null} about={about(dialog.row)} onClose={() => setDialog(null)} />}
      {dialog?.kind === "message" && (
        <MessageDialog patient={asPatient(dialog.row)} recall={null} about={about(dialog.row, dialog.time)} templates={FOLLOWUP_TEMPLATES.asap} practice={practice} devOutbox={props.devOutbox} onClose={() => setDialog(null)} />
      )}
    </div>
  );
}

function EarlierTimes({ row, operatories, providers, busy, onTake, onOffer }: { row: AsapRow; operatories: Named[]; providers: Prov[]; busy: boolean; onTake: (t: Time) => void; onOffer: (t: Time) => void }) {
  const [times, setTimes] = useState<Time[] | null>(null);
  useEffect(() => {
    let live = true;
    earlierTimes(row.id).then((t) => live && setTimes(t));
    return () => {
      live = false;
    };
  }, [row.id]);
  if (!times) return <p className="py-1 text-[12.5px] text-muted">Looking for earlier times…</p>;
  if (!times.length) return <p className="py-1 text-[12.5px] text-muted">No earlier time with {row.providerAbbr} fits their days and times before {short(row.date)}.</p>;
  return (
    <div className="py-1">
      <div className="text-[11px] text-muted">Open {row.durationMin}-minute times with {row.providerAbbr}, soonest first. Text the offer, or move them once they say yes.</div>
      <ul className="mt-1.5 flex flex-wrap gap-2">
        {times.map((t) => (
          <li key={`${t.date}-${t.startMin}-${t.operatoryId}`} className="flex items-center gap-1 rounded-md border border-line bg-panel px-2 py-1 text-[12.5px]">
            <span className="font-medium">{short(t.date)} {minToLabel(t.startMin)}</span>
            <span className="text-muted">· {operatories.find((o) => o.id === t.operatoryId)?.name}{t.providerId !== row.providerId ? ` · ${providers.find((p) => p.id === t.providerId)?.abbr}` : ""}</span>
            <button className="ml-1 text-accent underline" disabled={busy} onClick={() => onTake(t)}>move</button>
            <button className="text-accent underline" onClick={() => onOffer(t)}>text</button>
          </li>
        ))}
      </ul>
    </div>
  );
}
