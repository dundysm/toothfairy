import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { and, desc, eq, type SQL } from "drizzle-orm";
import { schema as s } from "@/db";
import { NoAccess } from "@/components/no-access";
import { getContext } from "@/lib/session";

export const metadata: Metadata = { title: "Audit log" };

const ENTITIES = ["patient", "appointment", "chart_entry", "ledger_entry", "user"];

export default function AuditPage({ searchParams }: PageProps<"/audit">) {
  return (
    <div className="p-6">
      <h1 className="mb-1 text-[17px] font-semibold tracking-tight">Audit log</h1>
      <p className="mb-4 text-[13px] text-muted">Every sign-in, record view, and change: who, what, when. Entries can&apos;t be edited.</p>
      <Suspense fallback={<div className="text-muted">Loading…</div>}>
        <Audit searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Audit({ searchParams }: { searchParams: PageProps<"/audit">["searchParams"] }) {
  const sp = await searchParams;
  const ctx = await getContext();
  if (!ctx.can("audit.view")) return <NoAccess role={ctx.user.role} what="the audit log" />;

  const entity = typeof sp.entity === "string" && ENTITIES.includes(sp.entity) ? sp.entity : "";
  const userId = Number(sp.user) || 0;
  const entityId = Number(sp.id) || 0;
  const where: SQL[] = [eq(s.auditEvents.practiceId, ctx.practiceId)];
  if (entity) where.push(eq(s.auditEvents.entity, entity));
  if (userId) where.push(eq(s.auditEvents.userId, userId));
  if (entity && entityId) where.push(eq(s.auditEvents.entityId, entityId));

  const rows = await ctx.db
    .select()
    .from(s.auditEvents)
    .where(and(...where))
    .orderBy(desc(s.auditEvents.at), desc(s.auditEvents.id))
    .limit(300);
  const users = await ctx.db.select({ id: s.users.id, name: s.users.name }).from(s.users).where(eq(s.users.practiceId, ctx.practiceId));

  const link = (e: (typeof rows)[number]) =>
    e.entity === "patient" && e.entityId ? `/patients/${e.entityId}` : null;

  return (
    <div className="flex flex-col gap-3">
      <form className="flex flex-wrap items-end gap-2" action="/audit">
        <div>
          <label className="label" htmlFor="entity">Record type</label>
          <select id="entity" name="entity" defaultValue={entity} className="input w-40">
            <option value="">All</option>
            {ENTITIES.map((e) => <option key={e} value={e}>{e.replace("_", " ")}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="user">Staff member</label>
          <select id="user" name="user" defaultValue={userId || ""} className="input w-44">
            <option value="">Everyone</option>
            {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </div>
        {entity && (
          <div>
            <label className="label" htmlFor="id">Record #</label>
            <input id="id" name="id" defaultValue={entityId || ""} className="input w-24" inputMode="numeric" />
          </div>
        )}
        <button className="btn">Filter</button>
        <span className="pb-2 text-xs text-muted">Showing latest {rows.length}</span>
      </form>
      <div className="card overflow-hidden">
        <table className="table">
          <thead>
            <tr>
              <th>When</th>
              <th>Who</th>
              <th>Action</th>
              <th>Record</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((e) => {
              const href = link(e);
              return (
                <tr key={e.id}>
                  <td className="whitespace-nowrap text-xs">{e.at.toLocaleString("en-US", { timeZone: ctx.practice.timezone })}</td>
                  <td>{e.actor}</td>
                  <td>
                    <span className={`chip ${e.action.startsWith("login_") ? "bg-red-50 text-red-700" : e.action === "view" ? "bg-slate-100 text-slate-600" : "bg-blue-50 text-blue-700"}`}>
                      {e.action.replace(/_/g, " ")}
                    </span>
                  </td>
                  <td className="text-xs">
                    {e.entity.replace("_", " ")}
                    {e.entityId ? (href ? <Link className="ml-1 underline" href={href}>#{e.entityId}</Link> : ` #${e.entityId}`) : ""}
                  </td>
                  <td className="max-w-[360px] truncate font-mono text-[11px] text-muted" title={e.data ? JSON.stringify(e.data) : ""}>
                    {e.data ? JSON.stringify(e.data) : ""}
                  </td>
                </tr>
              );
            })}
            {!rows.length && <tr><td colSpan={5} className="py-6 text-center text-muted">No events match.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
