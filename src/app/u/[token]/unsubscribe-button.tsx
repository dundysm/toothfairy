"use client";

import { useState, useTransition } from "react";
import { unsubscribe } from "../actions";

export function UnsubscribeButton({ token, masked, practice, phone, done: initiallyDone }: { token: string; masked: string; practice: string; phone: string | null; done: boolean }) {
  const [done, setDone] = useState(initiallyDone);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  if (done) {
    return (
      <>
        <h1 className="mt-2 text-[19px] font-semibold">You&apos;re unsubscribed</h1>
        <p className="mt-2 text-[14px] text-muted">
          {practice} won&apos;t email {masked} anymore, including appointment reminders and statements. Changed your mind? Call {phone ? `${phone}` : "the office"} and we&apos;ll turn email back on.
        </p>
      </>
    );
  }
  return (
    <>
      <h1 className="mt-2 text-[19px] font-semibold">Stop emails from {practice}?</h1>
      <p className="mt-2 text-[14px] text-muted">We&apos;ll stop emailing {masked}. That includes appointment reminders and statements.</p>
      {error && <p className="mt-2 text-[13px] text-danger" role="alert">{error}</p>}
      <button
        className="btn btn-primary mt-4 w-full py-2.5 text-[15px]"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await unsubscribe(token);
            if (r.ok) setDone(true);
            else setError(r.error);
          })
        }
      >
        {pending ? "Unsubscribing…" : "Unsubscribe"}
      </button>
    </>
  );
}
