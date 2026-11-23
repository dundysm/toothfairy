"use client";

import { useState, useTransition } from "react";
import { saveTextingSettings } from "@/app/messages-actions";
import { DEFAULT_AFTER_HOURS_REPLY, DEFAULT_QUICK_REPLIES } from "@/lib/texting";

type Props = {
  smsNumber: string;
  afterHours: string | null;
  quickReplies: string[];
  provider: "twilio" | "dev-outbox" | "none";
  origin: string;
};

export function TextingSettings(props: Props) {
  const [number, setNumber] = useState(props.smsNumber);
  const [afterOn, setAfterOn] = useState(!!props.afterHours);
  const [afterText, setAfterText] = useState(props.afterHours ?? DEFAULT_AFTER_HOURS_REPLY);
  const [quick, setQuick] = useState((props.quickReplies.length ? props.quickReplies : DEFAULT_QUICK_REPLIES).join("\n"));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  return (
    <section id="texting" className="card scroll-mt-4 overflow-hidden">
      <div className="border-b border-line px-4 py-2.5">
        <h2 className="text-[13px] font-semibold">Texting</h2>
        <p className="mt-0.5 text-xs text-muted">
          Two-way texts with patients. Replies to reminders and anything patients text you land in Messages. STOP, START and HELP are handled automatically, and “C” or “Yes” after an appointment reminder confirms the visit.
        </p>
      </div>
      <div className="grid gap-3 px-4 py-3 text-[13px]">
        <div className="rounded-md bg-bg px-3 py-2 text-[12px]">
          {props.provider === "twilio" ? (
            <>
              <strong>Provider: Twilio.</strong> Set the number&apos;s incoming-message webhook to <code className="font-mono">{props.origin}/api/sms/inbound</code> (HTTP POST). Delivery updates go to <code className="font-mono">{props.origin}/api/sms/status</code>.
            </>
          ) : props.provider === "dev-outbox" ? (
            <>
              <strong>No texting provider connected (dev outbox).</strong> Texts are stored but never sent. To go live, set TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN on the server, register the number for 10DLC, and sign Twilio&apos;s BAA.
            </>
          ) : (
            <>
              <strong>No texting provider connected.</strong> Texts fail until TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN are set on the server.
            </>
          )}
        </div>
        <div>
          <label className="label" htmlFor="sms-number">Practice texting number</label>
          <input id="sms-number" className="input w-48" value={number} onChange={(e) => setNumber(e.target.value)} placeholder="(919) 555-0100" />
          <p className="mt-0.5 text-[11px] text-muted">The number texts come from and patients reply to.</p>
        </div>
        <div>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={afterOn} onChange={(e) => setAfterOn(e.target.checked)} />
            <span className="font-medium">Auto-reply when the office is closed</span>
          </label>
          <p className="ml-6 text-[11px] text-muted">Uses your office hours and closed days. Goes to each number at most once every 12 hours.</p>
          {afterOn && <textarea className="input mt-1 w-full" rows={2} value={afterText} maxLength={320} onChange={(e) => setAfterText(e.target.value)} aria-label="After-hours reply" />}
        </div>
        <div>
          <label className="label" htmlFor="sms-quick">Quick replies (one per line)</label>
          <textarea id="sms-quick" className="input w-full font-mono text-[12px]" rows={5} value={quick} onChange={(e) => setQuick(e.target.value)} />
          <p className="mt-0.5 text-[11px] text-muted">Shown above the message box. You can use {"{first_name}"}, {"{practice}"} and {"{practice_phone}"}.</p>
        </div>
        <div className="flex items-center gap-3">
          <button
            className="btn btn-primary btn-sm"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await saveTextingSettings({ smsNumber: number, afterHoursOn: afterOn, afterHoursText: afterText, quickReplies: quick.split("\n") });
                setMsg(r.ok ? { ok: true, text: "Saved" } : { ok: false, text: r.error });
              })
            }
          >
            Save texting settings
          </button>
          {msg && <span className={`text-[12px] ${msg.ok ? "text-accent" : "text-danger"}`}>{msg.text}</span>}
        </div>
      </div>
    </section>
  );
}
