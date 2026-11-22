"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { createClaim } from "@/app/claim-actions";
import type { ClaimListRow, UnbilledRow } from "@/server/claims";
import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";
import { ClaimTable } from "@/components/claim-table";

export function ClaimsTab(props: { patientId: number; unbilled: UnbilledRow[]; claims: ClaimListRow[]; canManage: boolean; hasCoverage: boolean }) {
  const { patientId, unbilled, claims, canManage, hasCoverage } = props;
  const router = useRouter();
  const [checked, setChecked] = useState<Set<number>>(() => new Set(unbilled.map((u) => u.id)));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const selected = unbilled.filter((u) => checked.has(u.id));

  function create() {
    start(async () => {
      const r = await createClaim(patientId, [...checked]);
      if (!r.ok) return setError(r.error);
      setError(null);
      if (r.ids?.length === 1) router.push(`/claims/${r.ids[0]}`);
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <section className="card overflow-hidden">
        <div className="flex items-center gap-3 border-b border-line px-4 py-2.5">
          <h2 className="text-[13px] font-semibold">Not yet billed to insurance</h2>
          <span className="text-xs text-muted">{unbilled.length} procedure{unbilled.length === 1 ? "" : "s"}</span>
          {canManage && unbilled.length > 0 && (
            <button className="btn btn-primary btn-sm ml-auto" disabled={pending || !selected.length || !hasCoverage} onClick={create} title={hasCoverage ? "" : "Add insurance first"}>
              Create claim ({money(selected.reduce((a, u) => a + u.feeCents, 0))})
            </button>
          )}
        </div>
        {!hasCoverage && unbilled.length > 0 && <p className="px-4 pt-2 text-[13px] text-warn">No primary insurance on file — add it on the Family &amp; insurance tab to bill these.</p>}
        {error && <p className="px-4 pt-2 text-[13px] text-danger">{error}</p>}
        <table className="table">
          <thead>
            <tr>
              <th className="w-8" />
              <th>Date</th>
              <th>Code</th>
              <th>Description</th>
              <th>Tooth</th>
              <th>Prov</th>
              <th className="text-right">Fee</th>
              <th className="text-right">Ins. est.</th>
            </tr>
          </thead>
          <tbody>
            {unbilled.map((u) => (
              <tr key={u.id}>
                <td>
                  {canManage && (
                    <input
                      type="checkbox"
                      aria-label={`Bill ${u.code}`}
                      checked={checked.has(u.id)}
                      onChange={(e) => {
                        const n = new Set(checked);
                        if (e.target.checked) n.add(u.id);
                        else n.delete(u.id);
                        setChecked(n);
                      }}
                    />
                  )}
                </td>
                <td>{formatDate(u.completedOn)}</td>
                <td className="font-mono text-xs">{u.code}</td>
                <td>{u.description}</td>
                <td className="font-mono">{[u.tooth ?? u.area, u.surfaces].filter(Boolean).join(" ")}</td>
                <td className="text-xs">{u.providerAbbr}</td>
                <td className="text-right tabular-nums">{money(u.feeCents)}</td>
                <td className="text-right tabular-nums text-muted">{u.insEstimateCents != null ? money(u.insEstimateCents) : "—"}</td>
              </tr>
            ))}
            {!unbilled.length && <tr><td colSpan={8} className="py-6 text-center text-muted">Everything completed has been billed.</td></tr>}
          </tbody>
        </table>
      </section>

      <section className="card overflow-hidden">
        <h2 className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Claims &amp; pre-authorizations</h2>
        <ClaimTable rows={claims} showPatient={false} />
      </section>
    </div>
  );
}
