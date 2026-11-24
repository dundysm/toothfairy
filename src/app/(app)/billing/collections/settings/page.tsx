import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { BillingTabs } from "@/components/billing-tabs";
import { NoAccess } from "@/components/no-access";
import { practiceLetters } from "@/lib/collections";
import { getContext } from "@/lib/session";
import { CollectionSettingsForm } from "./settings-form";

export const metadata: Metadata = { title: "Collection settings" };

export default function CollectionSettingsPage() {
  return (
    <div className="flex flex-col">
      <BillingTabs active="collections" />
      <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
        <Settings />
      </Suspense>
    </div>
  );
}

async function Settings() {
  const ctx = await getContext();
  if (!ctx.can("practice.manage")) return <NoAccess role={ctx.user.role} what="collection settings" />;
  const p = ctx.practice;
  return (
    <div className="flex max-w-3xl flex-col gap-4 p-6">
      <Link href="/billing/collections" className="text-xs text-muted hover:underline">← Collections</Link>
      <CollectionSettingsForm afterDays={p.collectionAfterDays} minCents={p.collectionMinCents} letters={practiceLetters(p.collectionLetters)} />
    </div>
  );
}
