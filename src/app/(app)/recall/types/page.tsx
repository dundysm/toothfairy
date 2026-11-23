import { Suspense } from "react";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { RecallTabs } from "@/components/recall-tabs";
import { getContext } from "@/lib/session";
import { listRecallTypes } from "@/server/recall";
import { listCodesWithFees } from "@/server/queries";
import { TypeManager } from "./type-manager";

export const metadata: Metadata = { title: "Recall types" };

export default function RecallTypesPage() {
  return (
    <div className="flex flex-col">
      <RecallTabs active="types" />
      <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
        <Types />
      </Suspense>
    </div>
  );
}

async function Types() {
  const ctx = await getContext();
  if (!ctx.can("schedule.view")) return <NoAccess role={ctx.user.role} what="recall setup" />;
  const [types, codes] = await Promise.all([listRecallTypes(ctx, { includeInactive: true }), listCodesWithFees(ctx)]);
  return (
    <div className="p-6">
      <TypeManager
        types={types.map((t) => ({ id: t.id, name: t.name, intervalMonths: t.intervalMonths, codes: t.codes, minutes: t.minutes, reason: t.reason, visitFeeCents: t.visitFeeCents, autoAssign: t.autoAssign, remind: t.remind, replacesTypeId: t.replacesTypeId, active: t.active }))}
        codes={codes.filter((c) => c.category !== "condition").map((c) => ({ code: c.code, description: c.description }))}
        canEdit={ctx.can("practice.manage")}
      />
    </div>
  );
}
