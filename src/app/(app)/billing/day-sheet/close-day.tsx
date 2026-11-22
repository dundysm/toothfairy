"use client";

import { useState, useTransition } from "react";
import { closeBooks } from "@/app/billing-actions";
import { formatDate } from "@/lib/dates";

export function CloseDay({ date }: { date: string }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      {error && <span className="text-xs text-danger">{error}</span>}
      <button
        className="btn btn-sm"
        disabled={pending}
        onClick={() => {
          if (!confirm(`Close the books through ${formatDate(date)}?\n\nAfter closing, nothing can be posted on or before that date. Corrections go on a later date. Only the owner can reopen.`)) return;
          start(async () => {
            const r = await closeBooks(date);
            setError(r.ok ? null : r.error);
          });
        }}
      >
        {pending ? "Closing…" : `Close ${formatDate(date)}`}
      </button>
    </>
  );
}
