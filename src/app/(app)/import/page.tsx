import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { getContext } from "@/lib/session";
import { listImportBatches } from "@/server/import";
import { NewImportButton } from "./new-import-button";

export const metadata: Metadata = { title: "Import data" };

export default function ImportPage() {
  return (
    <div className="p-6">
      <h1 className="text-[17px] font-semibold tracking-tight">Import data</h1>
      <p className="mt-0.5 mb-4 max-w-3xl text-[13px] text-muted">
        Move a practice over from Dentrix: patients and families, providers, insurance, chart history, appointments, balances, recall and clinical notes. Every import is checked first (nothing is written), runs as one step, and can be undone until the practice starts working on the imported records.
      </p>
      <Suspense fallback={<div className="text-muted">Loading…</div>}>
        <Batches />
      </Suspense>
    </div>
  );
}

const STATUS: Record<string, string> = { draft: "bg-slate-100 text-slate-700", imported: "bg-accent-soft text-accent", undone: "bg-slate-100 text-slate-500" };

async function Batches() {
  const ctx = await getContext();
  if (!ctx.can("practice.manage")) return <NoAccess role={ctx.user.role} what="data import" />;
  const rows = await listImportBatches(ctx);
  const fmt = (d: Date) => d.toLocaleString("en-US", { timeZone: ctx.practice.timezone, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  return (
    <div className="flex max-w-4xl flex-col gap-4">
      <section className="card p-4">
        <h2 className="text-[13px] font-semibold">Before you start</h2>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-[13px]">
          <li>Pick a conversion day (usually after closing on a Friday). Stop entering work in Dentrix from then on.</li>
          <li>Export each list from Dentrix to CSV — patients, providers, insurance, fee schedule, procedures, appointments, and either the full ledger or an aging (balances) report, plus continuing care and clinical notes. A conversion vendor or your Dentrix reports can produce these; column names don&apos;t need to match ours.</li>
          <li>Print the Dentrix totals you&apos;ll compare against: aging report total, active patient count, and future appointment count.</li>
          <li>Upload, match columns, run Check, fix anything it flags, then Import and compare the totals.</li>
        </ol>
      </section>
      <div className="flex">
        <NewImportButton />
      </div>
      <section className="card overflow-hidden">
        <table className="table">
          <thead>
            <tr><th>Import</th><th>Started</th><th>By</th><th>Status</th><th>Patients</th><th /></tr>
          </thead>
          <tbody>
            {rows.map(({ batch: b, by }) => {
              const totals = (b.report as { totals?: { patients: number } } | null)?.totals;
              return (
                <tr key={b.id}>
                  <td className="font-medium">Dentrix import #{b.id}</td>
                  <td className="text-[12px]">{fmt(b.createdAt)}</td>
                  <td className="text-[12px]">{by ?? "—"}</td>
                  <td><span className={`chip ${STATUS[b.status]}`}>{b.status === "imported" ? `Imported ${b.importedAt ? fmt(b.importedAt) : ""}` : b.status === "undone" ? "Undone" : "Draft"}</span></td>
                  <td className="tabular-nums">{totals?.patients ?? "—"}</td>
                  <td className="text-right"><Link className="text-xs text-accent underline" href={`/import/${b.id}`}>Open</Link></td>
                </tr>
              );
            })}
            {!rows.length && <tr><td colSpan={6} className="py-6 text-center text-muted">No imports yet.</td></tr>}
          </tbody>
        </table>
      </section>
    </div>
  );
}
