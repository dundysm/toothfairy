"use client";

import { useState, useTransition } from "react";
import { thankYouSent } from "@/app/referral-actions";

/** Print the letter and mark the referrals thanked. */
export function ThankYouButton({ patientIds }: { patientIds: number[] }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <span className="flex items-center gap-2">
      {error && <span className="text-[12px] text-danger">{error}</span>}
      <button
        className="btn btn-primary btn-sm"
        disabled={pending}
        onClick={() => {
          window.print();
          start(async () => {
            const r = await thankYouSent(patientIds);
            if (!r.ok) setError(r.error);
          });
        }}
      >
        Print and mark thanked
      </button>
    </span>
  );
}
