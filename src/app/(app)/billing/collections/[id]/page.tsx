import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BillingTabs } from "@/components/billing-tabs";
import { NoAccess } from "@/components/no-access";
import { collectionEvents, collectionRow } from "@/db/collections";
import { STAGE_LABEL } from "@/lib/collections";
import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";
import { audit, getContext } from "@/lib/session";
import { CollectionActions } from "./collection-actions-panel";

export const metadata: Metadata = { title: "Collection account" };

const KIND_LABEL = { note: "Note", call: "Call", letter: "Letter", promise: "Promise", stage: "Status", agency_payment: "Agency payment" } as const;

export default function CollectionAccountPage({ params }: PageProps<"/billing/collections/[id]">) {
  return (
    <div className="flex flex-col">
      <BillingTabs active="collections" />
      <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
        <Account params={params} />
      </Suspense>
    </div>
  );
}

async function Account({ params }: Pick<PageProps<"/billing/collections/[id]">, "params">) {
  const ctx = await getContext();
  if (!ctx.can("ledger.view")) return <NoAccess role={ctx.user.role} what="collections" />;
  const gid = Number((await params).id);
  if (!Number.isInteger(gid) || gid <= 0) notFound();
  const row = await collectionRow(ctx.db, ctx.practice, ctx.today, gid);
  if (!row) notFound();
  const events = row.account ? await collectionEvents(ctx.db, ctx.practiceId, row.account.id) : [];
  await audit(ctx, "view", "collection_account", row.account?.id ?? null, { guarantorId: gid });
  const a = row.account;
  const stage = a?.stage ?? null;
  const cards: [string, string, boolean?][] = [
    ["Balance", money(row.balanceCents)],
    ["0–30", money(row.aging.current)],
    ["31–60", money(row.aging.d31_60)],
    ["61–90", money(row.aging.d61_90)],
    ["90+", money(row.aging.over90), row.aging.over90 > 0],
    ["Insurance expected", money(row.pendingInsuranceCents)],
  ];

  return (
    <div className="grid grid-cols-1 gap-4 p-6 xl:grid-cols-[1fr_360px]">
      <div className="flex flex-col gap-4">
        <div>
          <Link href={`/billing/collections${stage && stage !== "closed" ? `?view=${stage === "agency" ? "agency" : "working"}` : ""}`} className="text-xs text-muted hover:underline">← Collections</Link>
          <h1 className="mt-1 flex flex-wrap items-center gap-2 text-[18px] font-semibold tracking-tight">
            {row.name}
            <span className="text-[13px] font-normal text-muted">#{row.chartNo}</span>
            <span className={`rounded px-2 py-0.5 text-[12px] font-medium ${!stage ? "bg-slate-100 text-slate-600" : stage === "closed" ? "bg-slate-100 text-slate-500" : "bg-danger-soft text-danger"}`}>{stage ? STAGE_LABEL[stage] : "Not in collections"}</span>
          </h1>
          <p className="text-[13px] text-muted">
            {[row.phone, row.email].filter(Boolean).join(" · ") || "No phone or email"} · <Link className="underline" href={`/patients/${row.guarantorId}?tab=ledger`}>Ledger</Link>
          </p>
        </div>

        <div className="grid grid-cols-3 gap-3 lg:grid-cols-6">
          {cards.map(([label, v, red]) => (
            <div key={label} className="card px-3 py-2.5">
              <div className="text-[11px] text-muted">{label}</div>
              <div className={`text-[15px] font-semibold tabular-nums ${red ? "text-danger" : ""}`}>{v}</div>
            </div>
          ))}
        </div>

        <div className="card grid grid-cols-1 gap-x-6 gap-y-1 px-4 py-3 text-[13px] sm:grid-cols-2">
          <div><span className="text-muted">Last payment:</span> {row.lastPayment ? `${money(row.lastPayment.cents)} on ${formatDate(row.lastPayment.on)}` : "never"}</div>
          <div><span className="text-muted">Last statement:</span> {row.lastStatement ? formatDate(row.lastStatement) : "none"}</div>
          {row.plan && (
            <div>
              <span className="text-muted">Payment plan:</span> <Link className="underline" href={`/billing/plans/${row.plan.id}`}>{money(row.plan.balanceCents)} left</Link>
              {row.plan.pastDueCents > 0 && <span className={row.plan.late ? "text-danger" : "text-warn"}> · {money(row.plan.pastDueCents)} behind</span>}
            </div>
          )}
          {a?.promiseCents && (
            <div className={row.promise === "broken" ? "text-danger" : row.promise === "kept" ? "text-accent" : ""}>
              <span className="text-muted">Promise:</span> {money(a.promiseCents)} by {formatDate(a.promiseOn)} — {row.promise} ({money(row.paidSincePromiseCents)} paid since)
            </div>
          )}
          {a?.nextActionOn && <div className={a.nextActionOn <= ctx.today ? "font-medium text-danger" : ""}><span className="font-normal text-muted">Follow up:</span> {formatDate(a.nextActionOn)}</div>}
          {a?.stage === "agency" && <div><span className="text-muted">Agency:</span> {a.agencyName}, since {formatDate(a.sentToAgencyOn)}{a.writtenOffCents ? ` · ${money(a.writtenOffCents)} written off` : ""}</div>}
        </div>

        <section className="card overflow-hidden">
          <h2 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Collection log</h2>
          <ul className="divide-y divide-line">
            {events.map(({ event: e, by }) => (
              <li key={e.id} className="flex gap-3 px-4 py-2.5 text-[13px]">
                <span className="w-24 shrink-0 text-[11px] text-muted">
                  {e.createdAt.toLocaleDateString("en-US", { timeZone: ctx.practice.timezone, month: "short", day: "numeric", year: "numeric" })}
                  <br />
                  {KIND_LABEL[e.kind]}
                </span>
                <span className="flex-1 whitespace-pre-wrap">{e.body}</span>
                <span className="shrink-0 text-[11px] text-muted">{by ?? ""}</span>
              </li>
            ))}
            {!events.length && <li className="px-4 py-6 text-center text-[13px] text-muted">Nothing logged yet.</li>}
          </ul>
        </section>
      </div>

      <CollectionActions
        guarantorId={row.guarantorId}
        stage={stage}
        balanceCents={row.balanceCents}
        hasPlan={!!row.plan}
        today={ctx.today}
        canPost={ctx.can("ledger.post")}
        canWriteOff={ctx.can("ledger.reverse")}
      />
    </div>
  );
}
