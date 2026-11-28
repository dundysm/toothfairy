import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { ClaimTable } from "@/components/claim-table";
import { NoAccess } from "@/components/no-access";
import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";
import { getContext } from "@/lib/session";
import { and, eq, sql } from "drizzle-orm";
import { schema as s } from "@/db";
import { getUnbilled, insuranceAging, listClaims } from "@/server/claims";
import { BillAllButton } from "./bill-all-button";

export const metadata: Metadata = { title: "Claims" };

const VIEWS = [
  { key: "outstanding", label: "Outstanding" },
  { key: "drafts", label: "Ready to send" },
  { key: "unbilled", label: "Not yet billed" },
  { key: "preauth", label: "Pre-authorizations" },
  { key: "closed", label: "Closed" },
] as const;

export default function ClaimsPage({ searchParams }: PageProps<"/claims">) {
  return (
    <div className="p-6">
      <h1 className="mb-4 text-[17px] font-semibold tracking-tight">Insurance claims</h1>
      <Suspense fallback={<div className="text-muted">Loading…</div>}>
        <Claims searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Claims({ searchParams }: { searchParams: PageProps<"/claims">["searchParams"] }) {
  const sp = await searchParams;
  const ctx = await getContext();
  if (!ctx.can("ledger.view")) return <NoAccess role={ctx.user.role} what="claims" />;
  const view = VIEWS.some((v) => v.key === sp.view) ? (sp.view as (typeof VIEWS)[number]["key"]) : "outstanding";

  const all = await listClaims(ctx);
  const unbilled = await getUnbilled(ctx);
  const aging = insuranceAging(all);
  const [{ openEras }] = await ctx.db.select({ openEras: sql<number>`count(*)::int` }).from(s.remittances).where(and(eq(s.remittances.practiceId, ctx.practiceId), eq(s.remittances.status, "open")));
  const claimsOnly = all.filter((c) => c.kind === "claim");
  const counts = {
    outstanding: claimsOnly.filter((c) => ["sent", "accepted"].includes(c.status)).length,
    drafts: all.filter((c) => c.status === "draft").length,
    unbilled: unbilled.length,
    preauth: all.filter((c) => c.kind === "predetermination" && c.status !== "void").length,
    closed: claimsOnly.filter((c) => ["paid", "denied", "replaced"].includes(c.status)).length,
  };
  const rows =
    view === "outstanding"
      ? claimsOnly.filter((c) => ["sent", "accepted"].includes(c.status)).sort((a, b) => (b.daysOut ?? 0) - (a.daysOut ?? 0))
      : view === "drafts"
        ? all.filter((c) => c.status === "draft")
        : view === "preauth"
          ? all.filter((c) => c.kind === "predetermination" && c.status !== "void")
          : claimsOnly.filter((c) => ["paid", "denied", "replaced"].includes(c.status));

  const buckets: [string, number][] = [
    ["0–30 days", aging.d0_30],
    ["31–60", aging.d31_60],
    ["61–90", aging.d61_90],
    ["90+", aging.over90],
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {buckets.map(([label, v]) => (
          <div key={label} className="card px-3 py-2.5">
            <div className="text-[11px] text-muted">{label}</div>
            <div className={`text-[15px] font-semibold tabular-nums ${label === "90+" && v ? "text-danger" : ""}`}>{money(v)}</div>
          </div>
        ))}
        <div className="card border-accent/40 bg-accent-soft px-3 py-2.5">
          <div className="text-[11px] text-accent">Expected from insurance</div>
          <div className="text-[15px] font-semibold tabular-nums">{money(aging.total)}</div>
          <div className="text-[11px] text-muted">{aging.count} claim{aging.count === 1 ? "" : "s"} out</div>
        </div>
      </div>

      <nav className="flex flex-wrap gap-1 border-b border-line">
        {VIEWS.map((v) => (
          <Link
            key={v.key}
            href={`/claims?view=${v.key}`}
            className={`border-b-2 px-3 py-2 text-[13px] font-medium ${view === v.key ? "border-accent text-accent" : "border-transparent text-muted hover:text-ink"}`}
          >
            {v.label} <span className="ml-0.5 text-xs opacity-60">{counts[v.key]}</span>
          </Link>
        ))}
        <Link href="/claims/era" className="ml-auto border-b-2 border-transparent px-3 py-2 text-[13px] font-medium text-muted hover:text-ink">
          ERAs {openEras > 0 && <span className="ml-0.5 rounded bg-warn-soft px-1 text-[11px] text-warn">{openEras}</span>}
        </Link>
      </nav>

      {view === "unbilled" ? (
        <section className="card overflow-hidden">
          <div className="flex items-center border-b border-line px-4 py-2.5">
            <span className="text-[13px] text-muted">
              {unbilled.filter((u) => u.hasCoverage).length} billable to insurance · {unbilled.filter((u) => !u.hasCoverage).length} self-pay
            </span>
            {ctx.can("claims.manage") && unbilled.some((u) => u.hasCoverage) && <BillAllButton />}
          </div>
          <table className="table">
            <thead>
              <tr><th>Date</th><th>Patient</th><th>Code</th><th>Description</th><th>Prov</th><th className="text-right">Fee</th><th>Insurance</th></tr>
            </thead>
            <tbody>
              {unbilled.map((u) => (
                <tr key={u.id} className={u.hasCoverage ? "" : "text-muted"}>
                  <td>{formatDate(u.completedOn)}</td>
                  <td><Link className="hover:underline" href={`/patients/${u.patientId}?tab=claims`}>{u.patientName}</Link></td>
                  <td className="font-mono text-xs">{u.code}</td>
                  <td>{u.description}</td>
                  <td className="text-xs">{u.providerAbbr}</td>
                  <td className="text-right tabular-nums">{money(u.feeCents)}</td>
                  <td className="text-xs">{u.hasCoverage ? "Yes" : "Self-pay"}</td>
                </tr>
              ))}
              {!unbilled.length && <tr><td colSpan={7} className="py-6 text-center text-muted">Nothing waiting to be billed.</td></tr>}
            </tbody>
          </table>
        </section>
      ) : (
        <section className="card overflow-hidden">
          <ClaimTable rows={rows} showPatient />
        </section>
      )}
    </div>
  );
}
