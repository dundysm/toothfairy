import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { getContext } from "@/lib/session";
import { formTemplatesForSetup } from "@/server/forms";
import { FormEditor } from "./form-editor";

export const metadata: Metadata = { title: "Edit form" };

export default function EditFormPage({ params }: PageProps<"/settings/forms/[id]">) {
  return (
    <div className="p-6">
      <Link href="/settings" className="text-xs text-muted hover:underline">← Practice settings</Link>
      <Suspense fallback={<div className="mt-3 text-muted">Loading…</div>}>
        <Edit params={params} />
      </Suspense>
    </div>
  );
}

async function Edit({ params }: { params: PageProps<"/settings/forms/[id]">["params"] }) {
  const { id } = await params;
  const ctx = await getContext();
  if (!ctx.can("practice.manage")) return <NoAccess role={ctx.user.role} what="form setup" />;
  if (id === "new") {
    return <FormEditor template={{ name: "", description: "", requiresSignature: false, newPatient: false, active: true, version: 0, fields: [{ id: "q1", type: "text", label: "" }] }} />;
  }
  const t = (await formTemplatesForSetup(ctx)).find((x) => x.id === Number(id));
  if (!t) notFound();
  return <FormEditor template={{ id: t.id, name: t.name, description: t.description ?? "", requiresSignature: t.requiresSignature, newPatient: t.newPatient, active: t.active, version: t.version, fields: t.fields }} />;
}
