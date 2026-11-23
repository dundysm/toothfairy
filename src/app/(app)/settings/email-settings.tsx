"use client";

import { useState, useTransition } from "react";
import { blockEmailAddress, saveEmailSettings, sendTestEmail, unblockEmailAddress } from "@/app/email-actions";
import { SUPPRESSION_LABEL } from "@/lib/email";

type Blocked = { id: number; email: string; reason: keyof typeof SUPPRESSION_LABEL; detail: string | null; at: string; by: string | null };

type Props = {
  practiceName: string;
  fromName: string | null;
  fromAddress: string | null;
  replyTo: string | null;
  envFrom: string | null;
  provider: { kind: "smtp" | "dev-outbox" | "none"; host: string | null };
  eventsReady: boolean;
  origin: string;
  blocked: Blocked[];
};

const REASON: Record<Blocked["reason"], string> = { unsubscribe: "Unsubscribed", bounce: "Bounced", complaint: "Spam complaint", manual: "Blocked by staff" };

export function EmailSettings(props: Props) {
  const [fromName, setFromName] = useState(props.fromName ?? "");
  const [fromAddress, setFromAddress] = useState(props.fromAddress ?? "");
  const [replyTo, setReplyTo] = useState(props.replyTo ?? "");
  const [block, setBlock] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<{ ok: true; message?: string } | { ok: false; error: string }>, okText: string, after?: () => void) =>
    start(async () => {
      const r = await fn();
      setMsg(r.ok ? { ok: true, text: r.message ?? okText } : { ok: false, text: r.error });
      if (r.ok) after?.();
    });
  const sender = fromAddress || props.envFrom;
  return (
    <section id="email" className="card scroll-mt-4 overflow-hidden">
      <div className="border-b border-line px-4 py-2.5">
        <h2 className="text-[13px] font-semibold">Email</h2>
        <p className="mt-0.5 text-xs text-muted">
          Reminders, follow-ups, form links and statements sent by email. Every email carries your practice&apos;s details and an unsubscribe link; patients who unsubscribe, addresses that bounce, and spam complaints are blocked automatically.
        </p>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 px-4 py-3 text-[13px]">
        <div className="rounded-md bg-bg px-3 py-2 text-[12px]">
          {props.provider.kind === "smtp" ? (
            <>
              <strong>Provider: SMTP ({props.provider.host}).</strong>{" "}
              {props.eventsReady ? (
                <>Point your provider&apos;s bounce and complaint notifications at <code className="font-mono">{props.origin}/api/email/events</code>.</>
              ) : (
                <>Set EMAIL_WEBHOOK_SECRET on the server to accept bounce and complaint notifications at <code className="font-mono">{props.origin}/api/email/events</code>. (Addresses the mail server refuses outright are blocked either way.)</>
              )}
            </>
          ) : props.provider.kind === "dev-outbox" ? (
            <>
              <strong>No email provider connected (dev outbox).</strong> Emails are stored but never sent. To go live, set SMTP_URL (or SMTP_HOST, SMTP_USER, SMTP_PASS) on the server for a provider that signs a HIPAA BAA, such as Amazon SES, Google Workspace, Microsoft 365 or Paubox.
            </>
          ) : (
            <>
              <strong>No email provider connected.</strong> Emails fail until SMTP_URL (or SMTP_HOST) is set on the server.
            </>
          )}
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label className="label" htmlFor="em-name">Sender name</label>
            <input id="em-name" className="input" value={fromName} onChange={(e) => setFromName(e.target.value)} placeholder={props.practiceName} maxLength={80} />
          </div>
          <div>
            <label className="label" htmlFor="em-from">From address</label>
            <input id="em-from" type="email" className="input" value={fromAddress} onChange={(e) => setFromAddress(e.target.value)} placeholder={props.envFrom ?? "hello@yourpractice.com"} />
          </div>
          <div>
            <label className="label" htmlFor="em-reply">Replies go to</label>
            <input id="em-reply" type="email" className="input" value={replyTo} onChange={(e) => setReplyTo(e.target.value)} placeholder={fromAddress || "the From address"} />
          </div>
        </div>
        <p className="-mt-1 text-[11px] text-muted">
          {sender ? (
            <>Patients see <strong>{fromName || props.practiceName}</strong> &lt;{sender}&gt;. </>
          ) : (
            <>Set a From address before going live. </>
          )}
          The From address&apos;s domain must be verified with your email provider (SPF and DKIM), or mailboxes will send your emails to spam. Patient replies go to your normal inbox; they don&apos;t come into Toothfairy.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn btn-primary btn-sm" disabled={pending} onClick={() => run(() => saveEmailSettings({ fromName, fromAddress, replyTo }), "Saved")}>Save</button>
          <button className="btn btn-sm" disabled={pending} onClick={() => run(sendTestEmail, "Sent")}>Send me a test email</button>
          {msg && <span className={`text-[12px] ${msg.ok ? "text-accent" : "text-danger"}`} role="status">{msg.text}</span>}
        </div>

        <div className="border-t border-line pt-3">
          <h3 className="text-[12px] font-semibold">Blocked addresses</h3>
          <p className="text-[11px] text-muted">Nothing is emailed to these. Remove one when the patient asks for email again, or when a bounced address has been corrected.</p>
          <div className="mt-2 overflow-x-auto">
          <table className="table text-[12px]">
            <thead><tr><th>Address</th><th>Why</th><th>When</th><th /></tr></thead>
            <tbody>
              {props.blocked.map((b) => (
                <tr key={b.id}>
                  <td className="font-mono text-[11px]">{b.email}</td>
                  <td>
                    {REASON[b.reason]}
                    {b.by ? ` (${b.by})` : ""}
                    {b.detail && <div className="max-w-56 truncate text-[11px] text-muted" title={b.detail}>{b.detail}</div>}
                  </td>
                  <td className="whitespace-nowrap text-muted">{new Date(b.at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</td>
                  <td className="text-right">
                    <button className="text-[12px] underline" disabled={pending} onClick={() => run(() => unblockEmailAddress(b.id), "Removed")}>Remove</button>
                  </td>
                </tr>
              ))}
              {!props.blocked.length && <tr><td colSpan={4} className="py-3 text-center text-muted">No blocked addresses.</td></tr>}
            </tbody>
          </table>
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            <input className="input w-64" type="email" value={block} onChange={(e) => setBlock(e.target.value)} placeholder="Block an address…" aria-label="Address to block" />
            <button className="btn btn-sm" disabled={pending || !block.trim()} onClick={() => run(() => blockEmailAddress(block), "Blocked", () => setBlock(""))}>Block</button>
          </div>
        </div>
      </div>
    </section>
  );
}
