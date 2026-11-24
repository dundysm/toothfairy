import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { BillingTabs } from "@/components/billing-tabs";
import { NoAccess } from "@/components/no-access";
import { collectionList, type CollectionView } from "@/db/collections";
import { money } from "@/lib/money";
import { localISODate } from "@/lib/dates";
import { getContext } from "@/lib/session";
import { CollectionTable, type CollectionItem } from "./collection-table";

export const metadata: Metadata = { title: "Collections" };

const VIEWS: { key: CollectionView; label: string }[] = [
  { key: "due", label: "Past due" },
  { key: "working", label: "Working" },
  { key: "agency", label: "At agency" },
  { key: "closed", label: "Closed" },
];

export default function CollectionsPage({ searchParams }: PageProps<"/billing/collections">) {
  return (
    <div className="flex flex-col">
      <BillingTabs active="collections" />
      <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
        <Collections searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Collections({ searchParams }: Pick<PageProps<"/billing/collections">, "searchParams">) {
  const ctx = await getContext();
  if (!ctx.can("ledger.view")) return <NoAccess role={ctx.user.role} what="collections" />;
  const sp = await searchParams;
  const view: CollectionView = VIEWS.some((v) => v.key === sp.view) ? (sp.view as CollectionView) : "due";
  const { rows, counts } = await collectionList(ctx.db, ctx.practice, ctx.today, view);
  const items: CollectionItem[] = rows.map((r) => ({
    guarantorId: r.guarantorId,
    name: r.name,
    chartNo: r.chartNo,
    phone: r.phone,
    balanceCents: r.balanceCents,
    aging: r.aging,
    pastDueCents: r.pastDueCents,
    lastPayment: r.lastPayment,
    lastStatement: r.lastStatement,
    reason: r.reason,
    plan: r.plan,
    stage: r.account?.stage ?? null,
    nextActionOn: r.account?.nextActionOn ?? null,
    promise: r.promise,
    promiseCents: r.account?.promiseCents ?? null,
    promiseOn: r.account?.promiseOn ?? null,
    agencyName: r.account?.agencyName ?? null,
    sentToAgencyOn: r.account?.sentToAgencyOn ?? null,
    writtenOffCents: r.account?.writtenOffCents ?? 0,
    updatedOn: r.account ? localISODate(r.account.updatedAt, ctx.practice.timezone) : null,
  }));
  const owed = rows.reduce((a, r) => a + Math.max(0, r.balanceCents), 0);

  return (
    <div className="flex flex-col gap-4 p-6">
      <section className="card overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2">
          <nav className="flex flex-wrap gap-1">
            {VIEWS.map((v) => (
              <Link key={v.key} href={`/billing/collections?view=${v.key}`} className={`rounded-md px-2.5 py-1 text-[13px] font-medium ${view === v.key ? "bg-accent-soft text-accent" : "text-muted hover:text-ink"}`}>
                {v.label} <span className="text-[11px] opacity-70">{counts[v.key]}</span>
              </Link>
            ))}
          </nav>
          <span className="ml-auto text-xs text-muted">
            {view === "due" && <>Owing {money(ctx.practice.collectionMinCents)}+ for over {ctx.practice.collectionAfterDays} days, or behind on a payment plan · </>}
            {money(owed)} owed on this list
          </span>
          {ctx.can("practice.manage") && <Link className="text-xs underline" href="/billing/collections/settings">Settings &amp; letters</Link>}
        </div>
        <CollectionTable view={view} items={items} today={ctx.today} canPost={ctx.can("ledger.post")} />
      </section>
      <p className="text-[12px] text-muted">
        Start working an account by logging a call, recording a promise to pay, or printing a letter. Accounts sent to a collection agency stop getting statements and finance charges. Insurance still expected is not counted as past due.
      </p>
    </div>
  );
}
