import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { labCaseDetail, listLabs } from "@/db/lab";
import { audit, getContext } from "@/lib/session";
import { listProviders } from "@/server/queries";
import { CaseDetail } from "./case-detail";

export const metadata: Metadata = { title: "Lab case" };
type Props = PageProps<"/lab-cases/[id]">;

export default function LabCasePage({ params }: Props) {
  return (
    <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
      <Detail params={params} />
    </Suspense>
  );
}

async function Detail({ params }: Pick<Props, "params">) {
  const { id } = await params;
  const ctx = await getContext();
  if (!ctx.can("schedule.view")) return <NoAccess role={ctx.user.role} what="lab cases" />;
  const d = await labCaseDetail(ctx.db, ctx.practiceId, Number(id) || 0, ctx.today);
  if (!d) notFound();
  await audit(ctx, "view", "lab_case", d.c.id);
  const [labs, providers] = await Promise.all([listLabs(ctx.db, ctx.practiceId), listProviders(ctx)]);
  return (
    <div className="mx-auto max-w-6xl p-6">
      <Link href="/lab-cases" className="text-xs text-muted hover:underline">← Lab cases</Link>
      <CaseDetail
        d={{ ...d, events: d.events.map((e) => ({ ...e, at: e.at.toISOString() })), remakes: d.remakes.map((r) => ({ id: r.id, status: r.status, remakeOfId: r.remakeOfId })), remakeOf: d.remakeOf ? { id: d.remakeOf.id, status: d.remakeOf.status } : null, c: { ...d.c, createdAt: d.c.createdAt.toISOString() } }}
        labs={labs.filter((l) => l.active || l.id === d.c.labId).map((l) => ({ id: l.id, name: l.name }))}
        dentists={providers.filter((p) => p.kind === "dentist").map((p) => ({ id: p.id, name: `${p.firstName} ${p.lastName}` }))}
        today={ctx.today}
        canEdit={ctx.can("schedule.edit")}
        canChart={ctx.can("chart.edit")}
        canSeeCost={ctx.can("ledger.view")}
      />
    </div>
  );
}
