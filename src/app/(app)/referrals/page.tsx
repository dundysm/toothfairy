import { Suspense } from "react";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { ReferralTabs } from "@/components/referral-tabs";
import { listContacts, referralRows, type ReferralView } from "@/db/referrals";
import { getContext } from "@/lib/session";
import { ReferralList } from "./referral-list";

export const metadata: Metadata = { title: "Referrals" };

export default function ReferralsPage({ searchParams }: PageProps<"/referrals">) {
  return (
    <Suspense fallback={<div className="p-6 text-muted">Loading referrals…</div>}>
      <Referrals searchParams={searchParams} />
    </Suspense>
  );
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

async function Referrals({ searchParams }: { searchParams: PageProps<"/referrals">["searchParams"] }) {
  const sp = await searchParams;
  const ctx = await getContext();
  const view: ReferralView = one(sp.view) === "open" ? "open" : one(sp.view) === "done" ? "done" : "attention";
  if (!ctx.can("patients.view")) return <NoAccess role={ctx.user.role} what="referrals" />;
  const contactId = Number(one(sp.to)) || null;
  const [rows, contacts] = await Promise.all([referralRows(ctx.db, ctx.practiceId, ctx.today, { view, contactId }), listContacts(ctx.db, ctx.practiceId)]);
  return (
    <div className="flex flex-col">
      <ReferralTabs active={view} />
      <ReferralList rows={rows} view={view} contacts={contacts.map((c) => ({ id: c.id, name: c.name }))} contactId={contactId} today={ctx.today} canEdit={ctx.can("patients.edit")} />
    </div>
  );
}
