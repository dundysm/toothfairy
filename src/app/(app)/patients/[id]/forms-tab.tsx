"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { applyForm, cancelPacket, sendForms } from "@/app/forms-actions";
import { isInput, type FormAnswers, type FormField } from "@/lib/forms";
import type { PatientForms } from "@/server/forms";

type Sub = PatientForms["submissions"][number];

const fmt = (iso: string, tz: string) => new Date(iso).toLocaleString("en-US", { timeZone: tz, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

export function FormsTab({ patientId, data, canEdit, contact, timezone }: { patientId: number; data: PatientForms; canEdit: boolean; contact: { textOk: boolean; phone: string | null; email: string | null; hasDob: boolean }; timezone: string }) {
  const [picked, setPicked] = useState<number[]>(data.templates.filter((t) => t.newPatient).map((t) => t.id));
  const [notice, setNotice] = useState<{ ok: boolean; text: string; url?: string } | null>(null);
  const [open, setOpen] = useState<number | null>(data.submissions.find((s) => !s.reviewedAt)?.id ?? null);
  const [pending, start] = useTransition();
  const send = (channel: "sms" | "email" | "link" | "office") =>
    start(async () => {
      const r = await sendForms(patientId, picked, channel);
      if (!r.ok) return setNotice({ ok: false, text: r.error });
      if (channel === "office" && r.url) {
        window.open(r.url, "_blank", "noopener");
        setNotice({ ok: true, text: "Opened on this device. Hand it to the patient; they'll confirm their date of birth first." });
      } else setNotice({ ok: true, text: r.message ?? "Link ready", url: r.url });
    });
  const toggle = (id: number) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const unreviewed = data.submissions.filter((s) => !s.reviewedAt).length;

  return (
    <div className="flex flex-col gap-4">
      {canEdit && (
        <section className="card p-4">
          <h2 className="text-[13px] font-semibold">Send forms</h2>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5 text-[13px]">
            {data.templates.map((t) => (
              <label key={t.id} className="flex items-center gap-1.5">
                <input type="checkbox" checked={picked.includes(t.id)} onChange={() => toggle(t.id)} />
                {t.name}
              </label>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button className="btn btn-primary btn-sm" disabled={pending || !picked.length || !contact.textOk || !contact.phone || !contact.hasDob} onClick={() => send("sms")} title={!contact.textOk ? "No text consent on file" : undefined}>Text the link</button>
            <button className="btn btn-sm" disabled={pending || !picked.length || !contact.email || !contact.hasDob} onClick={() => send("email")}>Email the link</button>
            <button className="btn btn-sm" disabled={pending || !picked.length || !contact.hasDob} onClick={() => send("office")}>Fill in on this device</button>
            <button className="btn btn-sm" disabled={pending || !picked.length || !contact.hasDob} onClick={() => send("link")}>Copy a link</button>
            {!contact.hasDob && <span className="text-[12px] text-warn">Add a birth date on Patient info first — patients use it to open their forms.</span>}
          </div>
          {notice && (
            <div className={`mt-3 rounded-md px-3 py-2 text-[13px] ${notice.ok ? "bg-accent-soft text-accent" : "bg-danger-soft text-danger"}`}>
              {notice.text}
              {notice.url && (
                <span className="ml-2">
                  <code className="rounded bg-panel px-1 text-[11px] text-ink">{notice.url}</code>
                  <button className="ml-2 underline" onClick={() => navigator.clipboard?.writeText(notice.url!)}>copy</button>
                </span>
              )}
            </div>
          )}
        </section>
      )}

      {data.packets.length > 0 && (
        <section className="card overflow-hidden">
          <h2 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Requests</h2>
          <table className="table">
            <tbody>
              {data.packets.map((p) => (
                <tr key={p.id}>
                  <td className="text-[12px]">{fmt(p.createdAt, timezone)}</td>
                  <td className="text-[12px]">{p.count} form{p.count === 1 ? "" : "s"} · {p.sentVia === "sms" ? "texted" : p.sentVia === "email" ? "emailed" : p.sentVia === "office" ? "in office" : p.sentVia === "booking" ? "with online booking" : "link"}</td>
                  <td className="text-[12px]">
                    {p.status === "completed" ? <span className="chip bg-accent-soft text-accent">Completed {fmt(p.completedAt!, timezone)}</span> : p.status === "cancelled" ? <span className="chip bg-slate-100 text-slate-500">Cancelled</span> : new Date(p.expiresAt) < new Date() ? <span className="chip bg-slate-100 text-slate-500">Expired</span> : <span className="chip bg-warn-soft text-warn">{p.openedAt ? "Started" : "Not opened yet"}</span>}
                  </td>
                  <td className="text-right">{canEdit && p.status === "open" && <button className="text-xs text-muted underline" onClick={() => start(async () => { const r = await cancelPacket(p.id); if (!r.ok) setNotice({ ok: false, text: r.error }); })}>cancel</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className="card overflow-hidden">
        <h2 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">
          Completed forms {unreviewed > 0 && <span className="chip ml-2 bg-warn-soft text-warn">{unreviewed} to review</span>}
        </h2>
        <ul className="divide-y divide-line">
          {data.submissions.map((s) => (
            <li key={s.id}>
              <button className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-[13px] hover:bg-bg" onClick={() => setOpen(open === s.id ? null : s.id)} aria-expanded={open === s.id}>
                <span className="font-medium">{s.templateName}</span>
                <span className="text-[12px] text-muted">{fmt(s.createdAt, timezone)}</span>
                {s.changed.length > 0 && <span className="chip bg-accent-soft text-accent">{s.changed.length} change{s.changed.length === 1 ? "" : "s"} since last time</span>}
                <span className="ml-auto text-[12px]">{s.reviewedAt ? <span className="text-muted">Reviewed{s.reviewer ? ` by ${s.reviewer}` : ""}</span> : <span className="font-medium text-warn">Needs review</span>}</span>
              </button>
              {open === s.id && <SubmissionView s={s} patientId={patientId} canEdit={canEdit} timezone={timezone} />}
            </li>
          ))}
          {!data.submissions.length && <li className="px-4 py-6 text-center text-[13px] text-muted">No forms yet.</li>}
        </ul>
      </section>
    </div>
  );
}

function answerText(f: FormField, a: FormAnswers) {
  const v = a[f.id];
  if (v == null || (Array.isArray(v) && !v.length) || v === "") return null;
  if (f.type === "yesno") return (v === "yes" ? "Yes" : "No") + (a[`${f.id}__details`] ? ` — ${a[`${f.id}__details`]}` : "");
  return Array.isArray(v) ? v.join(", ") : v;
}

function SubmissionView({ s, patientId, canEdit, timezone }: { s: Sub; patientId: number; canEdit: boolean; timezone: string }) {
  const [chosen, setChosen] = useState<string[]>(s.chartChanges.map((c) => c.field));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const changed = new Set(s.changed);
  return (
    <div className="grid gap-4 border-t border-line bg-bg/50 px-4 py-3 lg:grid-cols-[1fr_320px]">
      <div className="text-[13px]">
        {s.previousAt && <p className="mb-2 text-[12px] text-muted">Highlighted answers changed since {fmt(s.previousAt, timezone)}.</p>}
        <dl className="divide-y divide-line rounded-md border border-line bg-panel">
          {s.fields.map((f) => {
            if (f.type === "heading") return <div key={f.id} className="bg-bg px-3 py-1.5 text-[12px] font-semibold">{f.label}</div>;
            if (!isInput(f)) return null;
            const text = answerText(f, s.answers);
            const yesAlert = f.type === "yesno" && f.alert && s.answers[f.id] === "yes";
            return (
              <div key={f.id} className={`grid grid-cols-[1fr_1fr] gap-3 px-3 py-1.5 ${changed.has(f.id) ? "bg-warn-soft/60" : ""}`}>
                <dt className="text-muted">{f.label}</dt>
                <dd className={yesAlert ? "font-semibold text-danger" : text ? "" : "text-muted"}>{text ?? "—"}</dd>
              </div>
            );
          })}
        </dl>
        {s.signature && (
          <div className="mt-3 rounded-md border border-line bg-panel p-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={s.signature} alt={`Signature of ${s.signedName}`} className="h-16" />
            <div className="text-[12px] text-muted">Signed by {s.signedName} · {s.signedAt ? fmt(s.signedAt, timezone) : ""}</div>
          </div>
        )}
        <p className="mt-2 text-[11px] text-muted">Form version {s.templateVersion} · fingerprint {s.contentHash.slice(0, 16)}… · <Link className="underline" href={`/patients/${patientId}/forms/${s.id}/print`} target="_blank">Print</Link></p>
      </div>
      <div>
        <h3 className="text-[12px] font-semibold">Update the chart</h3>
        {s.chartChanges.length ? (
          <ul className="mt-1.5 flex flex-col gap-1.5 text-[12px]">
            {s.chartChanges.map((c) => (
              <li key={c.field} className="rounded-md border border-line bg-panel p-2">
                <label className="flex items-start gap-2">
                  <input type="checkbox" className="mt-0.5" disabled={!canEdit} checked={chosen.includes(c.field)} onChange={(e) => setChosen((x) => (e.target.checked ? [...x, c.field] : x.filter((y) => y !== c.field)))} />
                  <span>
                    <span className="font-medium">{c.label}</span>
                    <span className="block text-muted line-through">{c.from || "(blank)"}</span>
                    <span className={`block ${c.field === "medicalAlerts" || c.field === "allergies" ? "font-medium text-danger" : ""}`}>{c.to}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-[12px] text-muted">Nothing on this form differs from the chart.</p>
        )}
        {canEdit && !s.reviewedAt && (
          <button
            className="btn btn-primary btn-sm mt-3 w-full"
            disabled={pending}
            onClick={() => start(async () => { const r = await applyForm(s.id, s.chartChanges.length ? chosen : []); setMsg(r.ok ? { ok: true, text: r.message ?? "Done" } : { ok: false, text: r.error }); })}
          >
            {pending ? "Saving…" : chosen.length && s.chartChanges.length ? `Update ${chosen.length} in chart & mark reviewed` : "Mark reviewed"}
          </button>
        )}
        {canEdit && s.reviewedAt && s.chartChanges.length > 0 && (
          <button className="btn btn-sm mt-3 w-full" disabled={pending} onClick={() => start(async () => { const r = await applyForm(s.id, chosen); setMsg(r.ok ? { ok: true, text: r.message ?? "Done" } : { ok: false, text: r.error }); })}>
            Update chart again
          </button>
        )}
        {msg && <p className={`mt-2 text-[12px] ${msg.ok ? "text-accent" : "text-danger"}`}>{msg.text}</p>}
      </div>
    </div>
  );
}
