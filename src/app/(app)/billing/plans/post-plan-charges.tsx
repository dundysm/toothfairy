"use client";

import { useState, useTransition } from "react";
import { postPlanChargesNow } from "@/app/payment-plan-actions";
import { money } from "@/lib/money";

/** "Post due interest & late fees" — the daily job does this too; the button is for offices without it. */
export function PostPlanCharges({ count, cents }: { count: number; cents: number }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!count && !msg) return <span className="ml-auto text-xs text-muted">Plan interest and late fees are up to date</span>;
  return (
    <div className="ml-auto flex items-center gap-2">
      {error && <span className="text-xs text-danger">{error}</span>}
      {msg ? (
        <span className="text-xs text-accent">{msg}</span>
      ) : (
        <button
          className="btn btn-sm"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const r = await postPlanChargesNow();
              if (!r.ok) return setError(r.error);
              setError(null);
              setMsg(`Posted ${r.count} charge${r.count === 1 ? "" : "s"} (${money(r.cents ?? 0)})`);
            })
          }
        >
          {pending ? "Posting…" : `Post ${count} due interest / late fee${count === 1 ? "" : "s"} (${money(cents)})`}
        </button>
      )}
    </div>
  );
}
