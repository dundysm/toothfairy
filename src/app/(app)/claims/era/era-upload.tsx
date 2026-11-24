"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { makeTestRemittance } from "@/app/era-actions";

type Result = { file: string; added: number[]; duplicates: number[]; warnings: string[]; error?: string };

export function EraUpload({ dev }: { dev: boolean }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [results, setResults] = useState<Result[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, start] = useTransition();
  const [drag, setDrag] = useState(false);

  async function upload(files: FileList | File[]) {
    if (!files.length) return;
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      for (const f of Array.from(files)) form.append("file", f);
      const res = await fetch("/api/era", { method: "POST", body: form });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Upload failed");
      const rs = body.results as Result[];
      const added = rs.flatMap((r) => r.added);
      if (added.length === 1 && rs.every((r) => !r.error)) router.push(`/claims/era/${added[0]}`);
      else {
        setResults(rs);
        router.refresh();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <section
      className={`card flex flex-col gap-2 p-4 ${drag ? "border-accent bg-accent-soft" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        upload(e.dataTransfer.files);
      }}
    >
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex-1 text-[13px]">
          <div className="font-medium">Load ERA files</div>
          <div className="text-muted">Drop 835 files here (usually .835, .era, .edi or .txt from your clearinghouse), or pick them.</div>
        </div>
        <label className="btn btn-primary btn-sm cursor-pointer">
          {busy ? "Loading…" : "Choose files"}
          <input ref={input} type="file" multiple accept=".835,.era,.edi,.txt,.x12,text/plain" className="sr-only" disabled={busy} onChange={(e) => e.target.files && upload(e.target.files)} />
        </label>
        {dev && (
          <button
            className="btn btn-sm"
            disabled={pending}
            title="Development only: writes an 835 paying some outstanding claims, as a carrier would"
            onClick={() =>
              start(async () => {
                const r = await makeTestRemittance();
                if (!r.ok) return setError(r.error);
                router.push(`/claims/era/${r.id}`);
              })
            }
          >
            {pending ? "Making…" : "Make a test ERA"}
          </button>
        )}
      </div>
      {error && <p className="text-[13px] text-danger">{error}</p>}
      {results && (
        <ul className="text-[12px]">
          {results.map((r) => (
            <li key={r.file} className={r.error ? "text-danger" : ""}>
              {r.file}: {r.error ?? `${r.added.length} new payment${r.added.length === 1 ? "" : "s"}${r.duplicates.length ? `, ${r.duplicates.length} loaded before (skipped)` : ""}`}
              {r.warnings.map((w) => <span key={w} className="block text-muted">{w}</span>)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
