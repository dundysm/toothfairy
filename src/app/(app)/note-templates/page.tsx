import { Suspense } from "react";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { getContext } from "@/lib/session";
import { listTemplates } from "@/server/clinical";
import { TemplateManager } from "./template-manager";

export const metadata: Metadata = { title: "Note templates" };

export default function NoteTemplatesPage() {
  return (
    <div className="p-6">
      <h1 className="mb-1 text-[17px] font-semibold tracking-tight">Clinical note templates</h1>
      <p className="mb-4 max-w-3xl text-[13px] text-muted">
        Write the note once; fill in the blanks per visit. <code className="rounded bg-bg px-1">{"{{Anesthetic: Lidocaine 2% | Articaine 4%}}"}</code> asks the clinician to pick one,{" "}
        <code className="rounded bg-bg px-1">{"{{Carpules}}"}</code> asks for free text, and <code className="rounded bg-bg px-1">{"{{procedures}}"}</code> fills in the procedures completed for the patient today.
      </p>
      <Suspense fallback={<div className="text-muted">Loading…</div>}>
        <Templates />
      </Suspense>
    </div>
  );
}

async function Templates() {
  const ctx = await getContext();
  if (!ctx.can("templates.manage")) return <NoAccess role={ctx.user.role} what="note templates" />;
  const rows = await listTemplates(ctx, { includeInactive: true });
  return <TemplateManager templates={rows.map((t) => ({ id: t.id, name: t.name, category: t.category, body: t.body, active: t.active }))} />;
}
