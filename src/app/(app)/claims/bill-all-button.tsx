"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { createAllUnbilledClaims } from "@/app/claim-actions";

export function BillAllButton() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <div className="ml-auto flex items-center gap-2">
      {msg && <span className="text-[13px] text-muted">{msg}</span>}
      <button
        className="btn btn-primary btn-sm"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await createAllUnbilledClaims();
            if (!r.ok) return setMsg(r.error);
            setMsg(`Created ${r.count} claim${r.count === 1 ? "" : "s"}`);
            router.push("/claims?view=drafts");
          })
        }
      >
        {pending ? "Creating…" : "Create claims for all insured"}
      </button>
    </div>
  );
}
