import Link from "next/link";
import type { ClaimListRow } from "@/server/claims";
import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";
import { CLAIM_STATUS } from "@/lib/status";

export function ClaimTable({ rows, showPatient }: { rows: ClaimListRow[]; showPatient: boolean }) {
  return (
    <div className="overflow-x-auto">
      <table className="table">
        <thead>
          <tr>
            <th>Claim</th>
            {showPatient && <th>Patient</th>}
            <th>Payer</th>
            <th>Service</th>
            <th>Status</th>
            <th className="text-right">Billed</th>
            <th className="text-right">Expected</th>
            <th className="text-right">Paid</th>
            <th className="text-right">Days out</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => (
            <tr key={c.id} className={c.status === "void" || c.status === "replaced" ? "text-muted" : ""}>
              <td>
                <Link href={`/claims/${c.id}`} className="font-medium hover:underline">#{c.id}</Link>
                <div className="text-[11px] text-muted">
                  {c.kind === "predetermination" ? "Pre-auth" : c.ordinal === 2 ? "Secondary" : "Primary"} · {c.lineCount} line{c.lineCount === 1 ? "" : "s"}
                </div>
                {c.replacesClaimId && <div className="text-[11px] text-muted">Corrects #{c.replacesClaimId}</div>}
              </td>
              {showPatient && (
                <td><Link href={`/patients/${c.patientId}?tab=claims`} className="hover:underline">{c.patientName}</Link></td>
              )}
              <td>{c.carrier}</td>
              <td className="whitespace-nowrap">{c.serviceDate ? formatDate(c.serviceDate) : "—"}</td>
              <td><span className={`chip ${CLAIM_STATUS[c.status].cls}`}>{CLAIM_STATUS[c.status].label}</span></td>
              <td className="text-right tabular-nums">{money(c.feeCents)}</td>
              <td className="text-right tabular-nums">{money(c.kind === "predetermination" && c.status === "received" ? c.approvedCents : c.expectedCents)}</td>
              <td className="text-right tabular-nums">{c.status === "paid" || c.status === "denied" ? money(c.paidCents) : ""}</td>
              <td className={`text-right tabular-nums ${(c.daysOut ?? 0) > 30 && ["sent", "accepted"].includes(c.status) ? "font-semibold text-danger" : ""}`}>
                {["sent", "accepted"].includes(c.status) ? c.daysOut : ""}
                {c.resentAt && ["sent", "accepted"].includes(c.status) && <div className="text-[11px] font-normal text-muted">resent</div>}
              </td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={9} className="py-6 text-center text-muted">No claims.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}
