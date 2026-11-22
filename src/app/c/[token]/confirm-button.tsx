"use client";

import { useState, useTransition } from "react";
import { confirmByLink } from "./actions";

export function ConfirmButton({ token }: { token: string }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div>
      <button
        className="btn btn-primary w-full py-2.5 text-[15px]"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await confirmByLink(token);
            setError(r.ok ? null : (r.error ?? "Something went wrong"));
          })
        }
      >
        {pending ? "Confirming…" : "Confirm my appointment"}
      </button>
      {error && <p className="mt-3 text-[13px] text-danger">{error}</p>}
    </div>
  );
}
