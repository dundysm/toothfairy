"use client";

import { useState, useTransition } from "react";
import { decideOnlineBooking } from "@/app/booking-actions";

export function DecisionButtons({ id, pending, needsReview }: { id: number; pending: boolean; needsReview: boolean }) {
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const act = (decision: "approve" | "decline" | "reviewed") => {
    const reason = decision === "decline" ? window.prompt("Decline this request? Optional note for the record:", "") : "";
    if (reason === null) return;
    start(async () => {
      const r = await decideOnlineBooking(id, decision, reason ?? undefined);
      setError(r.ok ? null : r.error);
    });
  };
  if (!pending && !needsReview) return null;
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex gap-1">
        {pending && <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => act("approve")}>Approve</button>}
        {pending && <button className="btn btn-danger btn-sm" disabled={busy} onClick={() => act("decline")}>Decline</button>}
        {!pending && needsReview && <button className="btn btn-sm" disabled={busy} onClick={() => act("reviewed")}>Checked</button>}
      </div>
      {error && <span className="text-[11px] text-danger">{error}</span>}
    </div>
  );
}
