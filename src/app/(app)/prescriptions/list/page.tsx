import { Suspense } from "react";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { RxTabs } from "@/components/rx-tabs";
import { listRxTemplates } from "@/db/rx";
import { getContext } from "@/lib/session";
import { RxListEditor } from "./rx-list-editor";

export const metadata: Metadata = { title: "Rx list" };

export default function RxListPage() {
  return (
    <div className="flex flex-col">
      <RxTabs active="list" />
      <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
        <List />
      </Suspense>
    </div>
  );
}

async function List() {
  const ctx = await getContext();
  if (!ctx.can("chart.view")) return <NoAccess role={ctx.user.role} what="the Rx list" />;
  const rows = await listRxTemplates(ctx.db, ctx.practiceId);
  return (
    <RxListEditor
      rows={rows.map((r) => ({ id: r.id, category: r.category, drug: r.drug, strength: r.strength, form: r.form, quantity: r.quantity, sig: r.sig, refills: r.refills, schedule: r.schedule, dispenseAsWritten: r.dispenseAsWritten, note: r.note, active: r.active }))}
      canEdit={ctx.can("templates.manage")}
    />
  );
}
