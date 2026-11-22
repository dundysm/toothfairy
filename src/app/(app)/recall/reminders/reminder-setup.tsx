"use client";

import { useState, useTransition } from "react";
import { runRemindersNow, saveReminderRule } from "@/app/recall-actions";
import type { RunSummary } from "@/jobs/reminders";
import { renderTemplate, smsSegments, TEMPLATE_TOKENS, unknownTokens, type TemplateVars } from "@/lib/recall";

export function RunReminders({ canRun, lastRun, cronConfigured }: { canRun: boolean; lastRun: string | null; cronConfigured: boolean }) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<RunSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const skipped = result ? Object.entries(result.skipped) : [];
  return (
    <section className="card flex flex-wrap items-center gap-x-6 gap-y-2 p-4">
      <div>
        <h2 className="text-[13px] font-semibold">Automatic reminders</h2>
        <p className="mt-0.5 text-xs text-muted">
          Last run: {lastRun ?? "never"}.{" "}
          {cronConfigured ? "Runs on schedule (cron) every 15 minutes." : "Scheduled runs are off until CRON_SECRET is set on the server; until then, run them here."} Nothing goes out between 9 PM and 8 AM.
        </p>
      </div>
      {canRun && (
        <button
          className="btn btn-primary ml-auto"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const r = await runRemindersNow();
              if (r.ok) { setResult(r.summary); setError(null); } else setError(r.error);
            })
          }
        >
          {pending ? "Running…" : "Run reminders now"}
        </button>
      )}
      {error && <p className="w-full text-[13px] text-danger">{error}</p>}
      {result && (
        <div className="w-full rounded-md bg-bg px-3 py-2 text-[13px]">
          {result.quiet ? (
            "It's quiet hours (9 PM – 8 AM), so nothing was sent."
          ) : (
            <>
              <strong>{result.sent} sent</strong>
              {result.failed ? <span className="text-danger"> · {result.failed} failed</span> : null}
              {skipped.length ? <span className="text-muted"> · not sent: {skipped.map(([why, n]) => `${n} ${why}`).join(", ")}</span> : null}
              {!result.sent && !result.failed && !skipped.length ? <span className="text-muted"> · nothing was due</span> : null}
            </>
          )}
        </div>
      )}
    </section>
  );
}

type Rule = {
  id?: number;
  kind: "appointment" | "recall";
  name: string;
  leadHours: number | null;
  leadDays: number | null;
  channel: "preferred" | "sms" | "email";
  smsBody: string;
  emailSubject: string;
  emailBody: string;
  active: boolean;
};

const CHANNEL_LABEL = { preferred: "Patient's preference (text, else email)", sms: "Text only", email: "Email only" };

function whenLabel(r: Rule) {
  if (r.kind === "appointment") {
    const h = r.leadHours ?? 0;
    return h % 24 === 0 ? `${h / 24} day${h === 24 ? "" : "s"} before the visit` : `${h} hour${h === 1 ? "" : "s"} before the visit`;
  }
  const d = r.leadDays ?? 0;
  return d > 0 ? `${d} days before due` : d === 0 ? "on the due date" : `${-d} days after due (overdue)`;
}

export function RuleEditor({ rules, canEdit, practice }: { rules: Rule[]; canEdit: boolean; practice: { name: string; phone: string } }) {
  const [editing, setEditing] = useState<Rule | null>(null);
  const groups: [Rule["kind"], string, string][] = [
    ["appointment", "Appointment reminders", "Sent before each scheduled visit, with a link the patient taps to confirm."],
    ["recall", "Recall reminders", "Sent to patients who are due and haven't booked. One per patient at a time."],
  ];
  return (
    <section className="card overflow-hidden">
      {groups.map(([kind, title, sub]) => (
        <div key={kind} className="border-b border-line last:border-b-0">
          <div className="flex items-center px-4 pt-3">
            <div>
              <h2 className="text-[13px] font-semibold">{title}</h2>
              <p className="text-xs text-muted">{sub}</p>
            </div>
            {canEdit && (
              <button
                className="btn btn-sm ml-auto"
                onClick={() =>
                  setEditing({ kind, name: "", leadHours: kind === "appointment" ? 24 : null, leadDays: kind === "recall" ? 0 : null, channel: "preferred", smsBody: "", emailSubject: "", emailBody: "", active: true })
                }
              >
                + Add
              </button>
            )}
          </div>
          <table className="table mt-2">
            <tbody>
              {rules.filter((r) => r.kind === kind).map((r) => (
                <tr key={r.id} className={r.active ? "" : "text-muted"}>
                  <td className="whitespace-nowrap">
                    <div className="font-medium">{r.name}</div>
                    <div className="text-[11px] text-muted">{whenLabel(r)} · {CHANNEL_LABEL[r.channel]}</div>
                  </td>
                  <td className="w-full max-w-0">
                    <div className="truncate text-[12px] text-muted" title={r.smsBody}>{r.smsBody}</div>
                  </td>
                  <td className="whitespace-nowrap">{r.active ? <span className="chip bg-accent-soft text-accent">On</span> : <span className="chip bg-slate-100 text-slate-500">Off</span>}</td>
                  <td className="text-right whitespace-nowrap">{canEdit && <button className="text-xs text-accent underline" onClick={() => setEditing(r)}>Edit</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      {editing && <RuleForm rule={editing} practice={practice} onClose={() => setEditing(null)} />}
    </section>
  );
}

function RuleForm({ rule, practice, onClose }: { rule: Rule; practice: { name: string; phone: string }; onClose: () => void }) {
  const [r, setR] = useState<Rule>(rule);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = <K extends keyof Rule>(k: K, v: Rule[K]) => setR((x) => ({ ...x, [k]: v }));
  const sample: TemplateVars = {
    first_name: "Maria",
    patient: "Maria Johnson",
    date: "Tue, Nov 24",
    time: "9:00 AM",
    provider: "Dr. Reyes",
    confirm_link: "https://app.example.com/c/Xy7Qk2LmNp4Rs8TvWb3Za",
    recall: "cleaning & exam",
    due_date: "Dec 15",
    practice: practice.name,
    practice_phone: practice.phone,
  };
  const smsPreview = renderTemplate(r.smsBody, sample);
  const seg = smsSegments(smsPreview);
  const bad = [...new Set([...unknownTokens(r.smsBody), ...unknownTokens(r.emailSubject), ...unknownTokens(r.emailBody)])];
  const tokens = TEMPLATE_TOKENS.filter(([k]) => (r.kind === "appointment" ? !["recall", "due_date"].includes(k) : !["date", "time", "provider", "confirm_link"].includes(k)));

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-auto bg-black/30 py-10" onMouseDown={onClose}>
      <div onMouseDown={(e) => e.stopPropagation()} className="card w-[760px] p-5 shadow-xl">
        <h2 className="text-[15px] font-semibold">{rule.id ? `Edit “${rule.name}”` : r.kind === "appointment" ? "New appointment reminder" : "New recall reminder"}</h2>
        <div className="mt-4 grid grid-cols-3 gap-3">
          <div>
            <label className="label" htmlFor="rf-name">Name</label>
            <input id="rf-name" className="input" value={r.name} onChange={(e) => set("name", e.target.value)} placeholder={r.kind === "appointment" ? "e.g. Day before" : "e.g. On the due date"} />
          </div>
          {r.kind === "appointment" ? (
            <div>
              <label className="label" htmlFor="rf-lead">Hours before the visit</label>
              <input id="rf-lead" type="number" min={1} className="input" value={r.leadHours ?? ""} onChange={(e) => set("leadHours", e.target.value === "" ? null : Number(e.target.value))} />
              <p className="mt-0.5 text-[11px] text-muted">48 = two days, 24 = one day</p>
            </div>
          ) : (
            <div>
              <label className="label" htmlFor="rf-lead">Days before due</label>
              <input id="rf-lead" type="number" className="input" value={r.leadDays ?? ""} onChange={(e) => set("leadDays", e.target.value === "" ? null : Number(e.target.value))} />
              <p className="mt-0.5 text-[11px] text-muted">0 = on the due date, −30 = a month overdue</p>
            </div>
          )}
          <div>
            <label className="label" htmlFor="rf-ch">Send by</label>
            <select id="rf-ch" className="input" value={r.channel} onChange={(e) => set("channel", e.target.value as Rule["channel"])}>
              {Object.entries(CHANNEL_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-4">
          <div>
            <label className="label" htmlFor="rf-sms">Text message</label>
            <textarea id="rf-sms" className="input font-mono text-[12px]" rows={5} value={r.smsBody} onChange={(e) => set("smsBody", e.target.value)} />
            <p className="mt-0.5 text-[11px] text-muted">As sent: {seg.length} characters, {seg.segments} text{seg.segments === 1 ? "" : "s"}{seg.segments > 1 ? " — shorter is cheaper" : ""}</p>
          </div>
          <div>
            <div className="label">Preview</div>
            <div className="rounded-2xl rounded-bl-sm bg-bg px-3 py-2 text-[13px] whitespace-pre-wrap">{smsPreview || <span className="text-muted">—</span>}</div>
          </div>
          <div>
            <label className="label" htmlFor="rf-subj">Email subject</label>
            <input id="rf-subj" className="input" value={r.emailSubject} onChange={(e) => set("emailSubject", e.target.value)} />
            <label className="label mt-2" htmlFor="rf-email">Email</label>
            <textarea id="rf-email" className="input font-mono text-[12px]" rows={7} value={r.emailBody} onChange={(e) => set("emailBody", e.target.value)} />
          </div>
          <div>
            <div className="label">Placeholders</div>
            <ul className="space-y-0.5 text-[12px]">
              {tokens.map(([k, label]) => (
                <li key={k}><code className="rounded bg-bg px-1">{`{${k}}`}</code> <span className="text-muted">{label}</span></li>
              ))}
            </ul>
            {bad.length > 0 && <p className="mt-2 text-[12px] text-danger">Unknown: {bad.map((b) => `{${b}}`).join(", ")}</p>}
          </div>
        </div>

        <label className="mt-4 flex items-center gap-2 text-[13px]">
          <input type="checkbox" checked={r.active} onChange={(e) => set("active", e.target.checked)} />
          Send automatically
        </label>
        {error && <p className="mt-3 text-[13px] text-danger">{error}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button
            className="btn btn-primary"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const res = await saveReminderRule(r);
                if (res.ok) onClose();
                else setError(res.error);
              })
            }
          >
            {pending ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}
