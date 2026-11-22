"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { cancelOnlineBooking } from "../../../actions";

export function CancelButton({ token }: { token: string }) {
  const router = useRouter();
  const [sure, setSure] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  if (!sure) return <button className="btn w-full" onClick={() => setSure(true)}>Cancel this appointment</button>;
  return (
    <div className="rounded-md border border-danger/30 bg-danger-soft/50 p-3 text-[13px]">
      <p>Cancel this visit? The time goes back to other patients.</p>
      <div className="mt-2 flex justify-center gap-2">
        <button className="btn" onClick={() => setSure(false)}>Keep it</button>
        <button
          className="btn btn-danger"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const r = await cancelOnlineBooking(token);
              if (r.ok) router.refresh();
              else setError(r.error ?? "Couldn't cancel");
            })
          }
        >
          {pending ? "Cancelling…" : "Yes, cancel"}
        </button>
      </div>
      {error && <p className="mt-2 text-danger">{error}</p>}
    </div>
  );
}
