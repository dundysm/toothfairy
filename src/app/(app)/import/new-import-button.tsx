"use client";

import { useState, useTransition } from "react";
import { createImportBatch } from "@/app/import-actions";

export function NewImportButton() {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex items-center gap-3">
      <button
        className="btn btn-primary"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await createImportBatch();
            if (r && !r.ok) setError(r.error);
          })
        }
      >
        {pending ? "Starting…" : "+ New Dentrix import"}
      </button>
      {error && <span className="text-[13px] text-danger">{error}</span>}
    </div>
  );
}
