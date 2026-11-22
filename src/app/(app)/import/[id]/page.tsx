import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { reconcileBatch, undoBlockers } from "@/db/importer";
import { getContext } from "@/lib/session";
import { getImportBatch } from "@/server/import";
import { ImportWizard, type WizardReport } from "./import-wizard";

export const metadata: Metadata = { title: "Dentrix import" };

export default function ImportBatchPage({ params }: PageProps<"/import/[id]">) {
  return (
    <div className="p-6">
      <Link href="/import" className="text-xs text-muted hover:underline">← Imports</Link>
      <Suspense fallback={<div className="mt-3 text-muted">Loading…</div>}>
        <Batch params={params} />
      </Suspense>
    </div>
  );
}

async function Batch({ params }: { params: PageProps<"/import/[id]">["params"] }) {
  const { id } = await params;
  const batchId = Number(id);
  if (!Number.isInteger(batchId) || batchId <= 0) notFound();
  const ctx = await getContext();
  if (!ctx.can("practice.manage")) return <NoAccess role={ctx.user.role} what="data import" />;
  const data = await getImportBatch(ctx, batchId);
  if (!data) notFound();
  const { batch, files } = data;
  const imported = batch.status === "imported";
  const [reconcile, blockers] = imported ? await Promise.all([reconcileBatch(ctx.db, ctx.practiceId, batch.id, ctx.today), undoBlockers(ctx.db, ctx.practiceId, batch.id)]) : [null, []];
  return (
    <ImportWizard
      batch={{
        id: batch.id,
        status: batch.status,
        options: batch.options,
        report: (batch.report as WizardReport | null) ?? null,
        reconcile: batch.reconcile ?? {},
        importedAt: batch.importedAt?.toLocaleString("en-US", { timeZone: ctx.practice.timezone, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) ?? null,
      }}
      files={files}
      reconcile={reconcile}
      blockers={blockers}
      devSample={process.env.NODE_ENV !== "production"}
      today={ctx.today}
    />
  );
}
