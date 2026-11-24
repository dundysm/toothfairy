import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { RecallTabs } from "@/components/recall-tabs";
import { isDevOutbox } from "@/jobs/transport";
import { getContext } from "@/lib/session";
import { listReminderRules, recentCommunications } from "@/server/recall";
import { RunReminders, RuleEditor } from "./reminder-setup";

export const metadata: Metadata = { title: "Reminders" };

export default function RemindersPage() {
  return (
    <div className="flex flex-col">
      <RecallTabs active="reminders" />
      <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
        <Reminders />
      </Suspense>
    </div>
  );
}

const PURPOSE: Record<string, string> = { appointment_reminder: "Appointment reminder", recall_reminder: "Recall", confirmation: "Confirmed", manual: "Contact", treatment_followup: "Treatment follow-up", asap_offer: "Earlier-time offer", patient_text: "Patient text", auto_reply: "Automatic reply", statement: "Statement", payment_receipt: "Payment receipt" };
const CHANNEL: Record<string, string> = { sms: "Text", email: "Email", phone: "Call", letter: "Letter", in_person: "In person" };

async function Reminders() {
  const ctx = await getContext();
  if (!ctx.can("schedule.view")) return <NoAccess role={ctx.user.role} what="reminders" />;
  const [rules, log] = await Promise.all([listReminderRules(ctx), recentCommunications(ctx, 14)]);
  const dev = isDevOutbox();
  const fmt = (d: Date) => d.toLocaleString("en-US", { timeZone: ctx.practice.timezone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return (
    <div className="flex flex-col gap-4 p-6">
      {dev && (
        <div className="rounded-md border border-warn/30 bg-warn-soft px-3 py-2 text-[13px] text-warn">
          <strong>Dev outbox:</strong> no text or email provider is connected, so messages are stored here and never delivered. A live practice needs an SMS and an email provider with a signed BAA.
        </div>
      )}
      <RunReminders
        canRun={ctx.can("schedule.edit")}
        lastRun={ctx.practice.remindersRunAt ? fmt(ctx.practice.remindersRunAt) : null}
        cronConfigured={!!process.env.CRON_SECRET}
      />
      <RuleEditor
        rules={rules.map((r) => ({ id: r.id, kind: r.kind, name: r.name, leadHours: r.leadHours, leadDays: r.leadDays, channel: r.channel, smsBody: r.smsBody, emailSubject: r.emailSubject, emailBody: r.emailBody, active: r.active }))}
        canEdit={ctx.can("practice.manage")}
        practice={{ name: ctx.practice.name, phone: ctx.practice.phone ?? "(555) 010-2000" }}
      />
      <section className="card overflow-x-auto">
        <div className="flex items-center border-b border-line px-4 py-2.5">
          <h2 className="text-[13px] font-semibold">Messages and contacts, last 14 days</h2>
          <span className="ml-auto text-xs text-muted">{log.length} shown</span>
        </div>
        <table className="table">
          <thead>
            <tr><th>When</th><th>Patient</th><th>What</th><th>How</th><th>Message</th><th>Status</th></tr>
          </thead>
          <tbody>
            {log.map((c) => (
              <tr key={c.id} className="align-top">
                <td className="whitespace-nowrap text-[12px]">{fmt(c.createdAt)}</td>
                <td className="whitespace-nowrap"><Link className="hover:underline" href={`/patients/${c.patientId}?tab=appointments`}>{c.patientName}</Link></td>
                <td className="text-[12px]">
                  {PURPOSE[c.purpose]}
                  <div className="text-[11px] text-muted">{c.ruleName ?? (c.byName ? `by ${c.byName}` : c.direction === "in" ? "from patient" : "")}{c.recallName ? ` · ${c.recallName}` : ""}</div>
                </td>
                <td className="text-[12px]">
                  {c.direction === "in" ? "← " : ""}{CHANNEL[c.channel]}
                  {c.toAddress && <div className="text-[11px] text-muted">{c.toAddress}</div>}
                </td>
                <td className="w-full max-w-0 min-w-56 text-[12px]">
                  {c.subject && <div className="font-medium">{c.subject}</div>}
                  {c.channel === "email" && c.direction === "out" && c.body && <Link className="text-[11px] text-accent underline" href={`/messages/email/${c.id}`}>View the email</Link>}
                  {c.body ? (
                    <details>
                      <summary className="cursor-pointer truncate text-muted">{c.body.split("\n")[0]}</summary>
                      <p className="mt-1 whitespace-pre-wrap">{c.body}</p>
                    </details>
                  ) : c.outcome ? (
                    <span className="text-muted">{c.outcome.replace("_", " ")}</span>
                  ) : null}
                </td>
                <td className="whitespace-nowrap text-[12px]">
                  {c.status === "sent" && (c.transport === "dev-outbox" ? <span className="chip bg-warn-soft text-warn">Dev outbox</span> : <span className="chip bg-accent-soft text-accent">Sent</span>)}
{c.status === "delivered" && <span className="chip bg-accent-soft text-accent">Delivered</span>}
{c.status === "received" && <span className="chip bg-slate-100 text-slate-700">Received</span>}
                  {c.status === "failed" && <span className="chip bg-danger-soft text-danger" title={c.error ?? ""}>Failed</span>}
                  {c.status === "queued" && <span className="chip bg-slate-100 text-slate-700">Queued</span>}
                  {c.status === "logged" && <span className="chip bg-slate-100 text-slate-700">Logged</span>}
                  {c.respondedAt && <div className="mt-0.5 text-[11px] text-accent">confirmed {fmt(c.respondedAt)}</div>}
                  {c.status === "failed" && c.error && <div className="mt-0.5 max-w-48 text-[11px] text-danger">{c.error}</div>}
                </td>
              </tr>
            ))}
            {!log.length && <tr><td colSpan={6} className="py-6 text-center text-muted">Nothing sent or logged in the last 14 days.</td></tr>}
          </tbody>
        </table>
      </section>
    </div>
  );
}
