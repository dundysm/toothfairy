import { Suspense } from "react";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { LabTabs } from "@/components/lab-tabs";
import { labSpend, listLabs } from "@/db/lab";
import { getContext } from "@/lib/session";
import { LabsEditor } from "./labs-editor";

export const metadata: Metadata = { title: "Labs" };

export default function LabsPage() {
  return (
    <div className="flex flex-col">
      <LabTabs active="labs" />
      <Suspense fallback={<div className="p-6 text-muted">Loading labs…</div>}>
        <Labs />
      </Suspense>
    </div>
  );
}

async function Labs() {
  const ctx = await getContext();
  if (!ctx.can("schedule.view")) return <NoAccess role={ctx.user.role} what="labs" />;
  const year = ctx.today.slice(0, 4);
  const [labs, spend] = await Promise.all([listLabs(ctx.db, ctx.practiceId), labSpend(ctx.db, ctx.practiceId, `${year}-01-01`, ctx.today)]);
  return (
    <LabsEditor
      labs={labs.map((l) => ({ id: l.id, name: l.name, contact: l.contact, phone: l.phone, email: l.email, address: l.address, website: l.website, accountNo: l.accountNo, turnaroundDays: l.turnaroundDays, turnarounds: l.turnarounds, notes: l.notes, active: l.active }))}
      spend={Object.fromEntries(spend.map((x) => [x.labId, x]))}
      year={year}
      canEdit={ctx.can("schedule.edit")}
      canSeeCost={ctx.can("ledger.view")}
    />
  );
}
