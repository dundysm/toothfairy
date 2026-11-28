"use client";

import { useState, useTransition } from "react";
import { addClaimLines, removeClaimLine, saveClaimDetails, updateClaimLine, type ClaimResult } from "@/app/claim-actions";
import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";

type Area = "mouth" | "tooth" | "surface" | "quadrant" | "arch";
type Line = { id: number; code: string; description: string; treatmentArea: Area; tooth: string | null; surfaces: string | null; area: string | null; serviceDate: string | null; feeCents: number; expectedCents: number };
type Addable = { id: number; code: string; description: string; where: string; completedOn: string | null; feeCents: number };

/** A draft claim, editable: fix tooth / surfaces / quadrant / date, take lines off, add procedures, remarks. */
export function ClaimEditor(props: {
  claimId: number;
  isPredet: boolean;
  isCorrection: boolean;
  today: string;
  remarks: string | null;
  originalPayerClaimNumber: string | null;
  lines: Line[];
  addable: Addable[];
}) {
  const { claimId, isPredet, isCorrection, today, lines, addable } = props;
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [remarks, setRemarks] = useState(props.remarks ?? "");
  const [orig, setOrig] = useState(props.originalPayerClaimNumber ?? "");
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [saved, setSaved] = useState(false);

  function run(fn: () => Promise<ClaimResult>, then?: () => void) {
    start(async () => {
      const r = await fn();
      if (!r.ok) return setError(r.error);
      setError(null);
      then?.();
    });
  }

  const total = lines.reduce((a, l) => ({ fee: a.fee + l.feeCents, expected: a.expected + l.expectedCents }), { fee: 0, expected: 0 });
  const detailsChanged = remarks !== (props.remarks ?? "") || (isCorrection && orig !== (props.originalPayerClaimNumber ?? ""));

  return (
    <section className="card flex flex-col gap-3 p-4 text-[13px]">
      <div>
        <h2 className="text-[14px] font-semibold">{isCorrection ? "What's corrected" : "Procedures on this claim"}</h2>
        <p className="text-[12px] text-muted">
          Fix a tooth, surface, quadrant or date here. Tooth and surface fixes also correct the procedure in the chart. To bill a different code, reverse the charge in the ledger and chart the right procedure, then add it here.
        </p>
      </div>
      <div className="overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th>Code</th>
              <th>Description</th>
              <th>Tooth / area</th>
              {!isPredet && <th>Service date</th>}
              <th className="text-right">Fee</th>
              <th className="text-right">Expected</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <LineRow key={`${l.id}-${l.tooth}-${l.surfaces}-${l.area}-${l.serviceDate}`} line={l} isPredet={isPredet} today={today} pending={pending} canRemove={lines.length > 1} run={run} />
            ))}
          </tbody>
          <tfoot>
            <tr className="font-semibold">
              <td colSpan={isPredet ? 3 : 4} className="text-right">Total</td>
              <td className="text-right tabular-nums">{money(total.fee)}</td>
              <td className="text-right tabular-nums text-muted">{money(total.expected)}</td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>

      {addable.length > 0 && (
        <div className="rounded-md border border-line px-3 py-2">
          <div className="text-[12px] font-medium">Add procedures</div>
          <ul className="mt-1 flex flex-col gap-0.5">
            {addable.map((a) => (
              <li key={a.id}>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={picked.has(a.id)}
                    onChange={() => setPicked((p) => { const n = new Set(p); if (n.has(a.id)) n.delete(a.id); else n.add(a.id); return n; })}
                  />
                  <span className="font-mono text-xs">{a.code}</span> {a.description} <span className="font-mono text-muted">{a.where}</span>
                  <span className="text-muted">· {formatDate(a.completedOn)} · {money(a.feeCents)}</span>
                </label>
              </li>
            ))}
          </ul>
          <button className="btn btn-sm mt-2" disabled={pending || !picked.size} onClick={() => run(() => addClaimLines(claimId, [...picked]), () => setPicked(new Set()))}>
            Add {picked.size || ""} to the claim
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-end gap-3">
        {isCorrection && (
          <div>
            <label className="label" htmlFor="orig-num">Payer&apos;s claim # for the original</label>
            <input id="orig-num" className="input w-48 font-mono" value={orig} onChange={(e) => { setOrig(e.target.value); setSaved(false); }} placeholder="from the EOB" />
          </div>
        )}
        <div className="min-w-64 flex-1">
          <label className="label" htmlFor="remarks">Remarks for the payer</label>
          <textarea id="remarks" className="input min-h-[2.5rem]" rows={2} maxLength={400} value={remarks} onChange={(e) => { setRemarks(e.target.value); setSaved(false); }} placeholder={isCorrection ? "e.g. Corrected tooth number: #14, not #15" : "Narrative, missing tooth dates, anything the payer should know"} />
        </div>
        <button className="btn btn-sm" disabled={pending || !detailsChanged} onClick={() => run(() => saveClaimDetails(claimId, { remarks, originalPayerClaimNumber: orig }), () => setSaved(true))}>
          {saved && !detailsChanged ? "Saved" : "Save"}
        </button>
      </div>
      {remarks.trim().length > 80 && <p className="text-[12px] text-muted">Electronic claims carry the first 80 characters; the paper claim prints all of it.</p>}
      {error && <p className="rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-danger">{error}</p>}
    </section>
  );
}

function LineRow({ line, isPredet, today, pending, canRemove, run }: { line: Line; isPredet: boolean; today: string; pending: boolean; canRemove: boolean; run: (fn: () => Promise<ClaimResult>) => void }) {
  const [tooth, setTooth] = useState(line.tooth ?? "");
  const [surfaces, setSurfaces] = useState(line.surfaces ?? "");
  const [area, setArea] = useState(line.area ?? "");
  const [date, setDate] = useState(line.serviceDate ?? "");
  const ta = line.treatmentArea;
  const changed = tooth !== (line.tooth ?? "") || surfaces !== (line.surfaces ?? "") || area !== (line.area ?? "") || date !== (line.serviceDate ?? "");
  return (
    <tr>
      <td className="font-mono text-xs">{line.code}</td>
      <td>{line.description}</td>
      <td>
        <div className="flex items-center gap-1">
          {(ta === "tooth" || ta === "surface") && (
            <input className="input w-14 py-1 text-center font-mono" value={tooth} onChange={(e) => setTooth(e.target.value.toUpperCase())} aria-label={`${line.code} tooth`} placeholder="#" maxLength={2} />
          )}
          {ta === "surface" && (
            <input className="input w-20 py-1 font-mono" value={surfaces} onChange={(e) => setSurfaces(e.target.value.toUpperCase())} aria-label={`${line.code} surfaces`} placeholder="MOD" maxLength={7} />
          )}
          {ta === "quadrant" && (
            <select className="input w-20 py-1" value={area} onChange={(e) => setArea(e.target.value)} aria-label={`${line.code} quadrant`}>
              <option value="">—</option>
              {["UR", "UL", "LL", "LR"].map((q) => <option key={q}>{q}</option>)}
            </select>
          )}
          {ta === "arch" && (
            <select className="input w-20 py-1" value={area} onChange={(e) => setArea(e.target.value)} aria-label={`${line.code} arch`}>
              <option value="">—</option>
              <option value="U">Upper</option>
              <option value="L">Lower</option>
            </select>
          )}
          {ta === "mouth" && <span className="text-muted">Whole mouth</span>}
        </div>
      </td>
      {!isPredet && (
        <td><input type="date" className="input w-36 py-1" max={today} value={date} onChange={(e) => setDate(e.target.value)} aria-label={`${line.code} service date`} /></td>
      )}
      <td className="text-right tabular-nums">{money(line.feeCents)}</td>
      <td className="text-right tabular-nums text-muted">{money(line.expectedCents)}</td>
      <td className="whitespace-nowrap text-right">
        {changed && (
          <button className="btn btn-primary btn-sm" disabled={pending} onClick={() => run(() => updateClaimLine(line.id, { tooth, surfaces, area, serviceDate: date }))}>Save</button>
        )}
        {canRemove && (
          <button className="btn btn-sm ml-1" disabled={pending} onClick={() => { if (confirm(`Take ${line.code} off this claim? It goes back to Not yet billed.`)) run(() => removeClaimLine(line.id)); }} aria-label={`Remove ${line.code}`}>
            Remove
          </button>
        )}
      </td>
    </tr>
  );
}
