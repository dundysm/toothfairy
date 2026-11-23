"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { BirthDateInput } from "@/components/birth-date-input";

/** The "confirm your date of birth" step in front of public patient links (forms, statements). */
export function BirthDateGate({ practice, title, who = "your", confirm }: { practice: string; title: string; who?: string; confirm: (dob: string) => Promise<{ ok: boolean; error?: string }> }) {
  const router = useRouter();
  const [dob, setDob] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <main className="mx-auto max-w-sm px-4 pt-16">
      <div className="card p-6">
        <p className="text-xs font-medium tracking-wide text-muted uppercase">{practice}</p>
        <h1 className="mt-2 text-[19px] font-semibold">{title}</h1>
        <p className="mt-1 text-[14px] text-muted">To keep your information private, please confirm {who} date of birth.</p>
        <form
          className="mt-4"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const r = await confirm(dob);
              if (r.ok) router.refresh();
              else setError(r.error ?? "That didn't work");
            });
          }}
        >
          <label className="label" htmlFor="dob">Date of birth</label>
          <BirthDateInput id="dob" value={dob} onChange={setDob} />
          {error && <p className="mt-2 text-[13px] text-danger" role="alert">{error}</p>}
          <button className="btn btn-primary mt-4 w-full py-2.5 text-[15px]" disabled={pending || !dob}>{pending ? "Checking…" : "Continue"}</button>
        </form>
      </div>
    </main>
  );
}
