import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { listRemittances } from "@/db/era";
import { formatDate, localISODate } from "@/lib/dates";
import { money } from "@/lib/money";
import { METHOD_LABEL } from "@/lib/x12-835";
import { getContext } from "@/lib/session";
import { EraUpload } from "./era-upload";

export const metadata: Metadata = { title: "ERAs" };

export default function EraListPage() {
  return (
    <div className="p-6">
      <Link href="/claims" className="text-xs text-muted hover:underline">← Claims</Link>
      <h1 className="mt-1 mb-4 text-[17px] font-semibold tracking-tight">Electronic remittances (ERA)</h1>
      <Suspense fallback={<div className="text-muted">Loading…</div>}>
        <Eras />
      </Suspense>
    </div>
  );
}

async function Eras() {
  const ctx = await getContext();
  if (!ctx.can("ledger.view")) return <NoAccess role={ctx.user.role} what="remittances" />;
  const rows = await listRemittances(ctx.db, ctx.practiceId);
  const open = rows.filter((r) => r.r.status === "open");
  return (
    <div className="flex flex-col gap-4">
      {ctx.can("claims.manage") && <EraUpload dev={process.env.NODE_ENV !== "production"} />}
      <section className="card overflow-hidden">
        <h2 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">
          Remittances {open.length > 0 && <span className="ml-1 rounded bg-warn-soft px-1.5 py-0.5 text-[11px] font-medium text-warn">{open.length} to finish</span>}
        </h2>
        <div className="overflow-x-auto">
          <table className="table">
            <thead>
              <tr><th>Paid</th><th>Payer</th><th>Payment</th><th className="text-right">Amount</th><th className="text-right">Claims</th><th>Status</th><th>Loaded</th></tr>
            </thead>
            <tbody>
              {rows.map(({ r, by, posted }) => (
                <tr key={r.id}>
                  <td className="whitespace-nowrap"><Link className="font-medium hover:underline" href={`/claims/era/${r.id}`}>{formatDate(r.paymentDate)}</Link></td>
                  <td>{r.payerName ?? "—"}</td>
                  <td className="text-[12px]">{METHOD_LABEL[r.method ?? ""] ?? r.method ?? "—"} {r.traceNumber && <span className="text-muted">#{r.traceNumber}</span>}</td>
                  <td className="text-right tabular-nums">{money(r.paymentCents)}</td>
                  <td className="text-right tabular-nums">{posted} / {r.claimCount}</td>
                  <td className="text-[12px]">{r.status === "done" ? <span className="text-accent">Done</span> : <span className="font-medium text-warn">Open</span>}</td>
                  <td className="text-[12px] text-muted">{formatDate(localISODate(r.createdAt, ctx.practice.timezone))}{by ? ` · ${by}` : ""}<div className="truncate text-[11px]">{r.fileName}</div></td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={7} className="py-8 text-center text-muted">No ERAs loaded yet. Download 835 files from your clearinghouse and load them above.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
      <p className="text-[12px] text-muted">
        Each payment in a file shows the claims it pays. Claims that match cleanly post in one click: insurance payment, contractual write-off, deductible, and denial reasons per line. Anything unusual (a reversal, a claim from another system, a line the payer left out) is left for you with the reason. Loading the same file twice does nothing.
      </p>
    </div>
  );
}
