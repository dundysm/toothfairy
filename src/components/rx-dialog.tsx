"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { reviewPrescription, writePrescription } from "@/app/rx-actions";
import type { RxIssue, Schedule } from "@/lib/rx";
import { dispenseLabel, rxTitle } from "@/lib/rx";

export type RxTemplateOption = { id: number; category: string; drug: string; strength: string | null; form: string | null; quantity: number; sig: string; refills: number; schedule: Schedule | null; dispenseAsWritten: boolean; note: string | null };
export type Prescriber = { id: number; name: string; hasDea: boolean };

type Draft = Omit<RxTemplateOption, "id" | "category"> & { templateId: number | null };
const EMPTY: Draft = { templateId: null, drug: "", strength: "", form: "", quantity: 1, sig: "", refills: 0, schedule: null, dispenseAsWritten: false, note: "" };

/**
 * Write a prescription: pick from the Rx list (or type one), choose the
 * prescriber, see the checks (allergies, blood thinners, DEA…) as you go, and
 * accept each warning before it can be written.
 */
export function RxDialog(props: {
  patient: { id: number; name: string; allergies: string | null; medicalAlerts: string | null; age: number | null };
  templates: RxTemplateOption[];
  prescribers: Prescriber[];
  defaultPrescriberId: number | null;
  onClose: () => void;
  onWritten: (id: number) => void;
}) {
  const { patient, templates, prescribers } = props;
  const [q, setQ] = useState("");
  const [d, setD] = useState<Draft | null>(null);
  const [providerId, setProviderId] = useState<number | null>(props.defaultPrescriberId ?? prescribers[0]?.id ?? null);
  const [issues, setIssues] = useState<RxIssue[]>([]);
  const [accepted, setAccepted] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return templates.filter((x) => !t || `${x.drug} ${x.strength ?? ""} ${x.category}`.toLowerCase().includes(t));
  }, [q, templates]);
  const groups = [...new Set(shown.map((t) => t.category))];

  // re-check whenever the draft or prescriber changes
  const input = d && providerId ? { ...d, patientId: patient.id, providerId } : null;
  const key = JSON.stringify(input);
  useEffect(() => {
    if (!input) return;
    let live = true;
    const t = setTimeout(() => reviewPrescription(input).then((r) => live && setIssues(r)), 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props]);

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((cur) => (cur ? { ...cur, [k]: v } : cur));
  const blocks = issues.filter((i) => i.level === "block");
  const warns = issues.filter((i) => i.level === "warn");
  const allAccepted = warns.every((w) => accepted.includes(w.text));

  function write() {
    if (!input) return;
    start(async () => {
      const r = await writePrescription(input, accepted);
      if (r.ok && r.id) props.onWritten(r.id);
      else if (!r.ok) {
        setError(r.error);
        if (r.review) setIssues(r.review);
      }
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-auto bg-black/30 py-10" onMouseDown={props.onClose}>
      <div onMouseDown={(e) => e.stopPropagation()} className="card w-[720px] p-5 text-[13px] shadow-xl">
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-[15px] font-semibold">Write a prescription</h2>
            <p className="text-xs text-muted">
              {patient.name}{patient.age != null ? ` · ${patient.age} yrs` : ""}
              {" · "}
              <span className={patient.allergies ? "font-medium text-danger" : ""}>Allergies: {patient.allergies || "none listed"}</span>
              {patient.medicalAlerts && <span className="font-medium text-danger"> · {patient.medicalAlerts}</span>}
            </p>
          </div>
          <button className="text-muted hover:text-ink" onClick={props.onClose} aria-label="Close">✕</button>
        </div>

        {!d ? (
          <div className="mt-3">
            <div className="flex gap-2">
              <input className="input" autoFocus placeholder="Search the Rx list: amoxicillin, ibuprofen, rinse…" value={q} onChange={(e) => setQ(e.target.value)} />
              <button className="btn btn-sm whitespace-nowrap" onClick={() => setD({ ...EMPTY, drug: q.trim() })}>Write one not on the list</button>
            </div>
            <div className="mt-2 max-h-[55vh] overflow-auto">
              {groups.map((g) => (
                <div key={g} className="mt-2">
                  <div className="text-[10.5px] font-semibold tracking-wide text-muted uppercase">{g}</div>
                  <ul className="divide-y divide-line">
                    {shown.filter((t) => t.category === g).map((t) => (
                      <li key={t.id}>
                        <button
                          className="w-full px-1 py-1.5 text-left hover:bg-bg"
                          onClick={() => {
                            setD({ templateId: t.id, drug: t.drug, strength: t.strength ?? "", form: t.form ?? "", quantity: t.quantity, sig: t.sig, refills: t.refills, schedule: t.schedule, dispenseAsWritten: t.dispenseAsWritten, note: t.note ?? "" });
                            setAccepted([]);
                          }}
                        >
                          <span className="font-medium">{rxTitle(t)}</span>
                          {t.schedule && <span className="ml-1.5 rounded bg-warn-soft px-1 text-[10px] font-semibold text-warn">C-{t.schedule}</span>}
                          <span className="text-muted"> · {dispenseLabel(t)}{t.refills ? ` · ${t.refills} refill${t.refills === 1 ? "" : "s"}` : ""}</span>
                          <div className="truncate text-[12px] text-muted">{t.sig}</div>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              {!shown.length && <p className="py-4 text-center text-muted">Nothing on the Rx list matches.</p>}
            </div>
          </div>
        ) : (
          <>
            <div className="mt-3 grid grid-cols-6 gap-3">
              <label className="col-span-3 flex flex-col gap-1">
                <span className="label">Drug</span>
                <input className="input" value={d.drug} maxLength={120} onChange={(e) => set("drug", e.target.value)} />
              </label>
              <label className="col-span-1 flex flex-col gap-1">
                <span className="label">Strength</span>
                <input className="input" value={d.strength ?? ""} maxLength={60} onChange={(e) => set("strength", e.target.value)} />
              </label>
              <label className="col-span-2 flex flex-col gap-1">
                <span className="label">Form</span>
                <input className="input" value={d.form ?? ""} maxLength={60} placeholder="tablet, capsule, rinse" onChange={(e) => set("form", e.target.value)} />
              </label>
              <label className="col-span-6 flex flex-col gap-1">
                <span className="label">Sig (directions)</span>
                <textarea className="input min-h-14" value={d.sig} maxLength={500} onChange={(e) => set("sig", e.target.value)} />
              </label>
              <label className="col-span-1 flex flex-col gap-1">
                <span className="label">Dispense #</span>
                <input className="input" type="number" min={1} max={999} value={d.quantity} onChange={(e) => set("quantity", Math.round(Number(e.target.value)))} />
              </label>
              <label className="col-span-1 flex flex-col gap-1">
                <span className="label">Refills</span>
                <input className="input" type="number" min={0} max={11} value={d.refills} onChange={(e) => set("refills", Math.round(Number(e.target.value)))} />
              </label>
              <label className="col-span-2 flex flex-col gap-1">
                <span className="label">Controlled</span>
                <select className="input" value={d.schedule ?? ""} onChange={(e) => set("schedule", (e.target.value || null) as Schedule | null)}>
                  <option value="">No</option>
                  {(["II", "III", "IV", "V"] as const).map((x) => <option key={x} value={x}>Schedule {x}</option>)}
                </select>
              </label>
              <label className="col-span-2 flex flex-col gap-1">
                <span className="label">Prescriber</span>
                <select className="input" value={providerId ?? ""} onChange={(e) => setProviderId(Number(e.target.value) || null)}>
                  {prescribers.map((p) => <option key={p.id} value={p.id}>Dr. {p.name}{d.schedule && !p.hasDea ? " (no DEA #)" : ""}</option>)}
                </select>
              </label>
              <label className="col-span-4 flex flex-col gap-1">
                <span className="label">Note to the pharmacist</span>
                <input className="input" value={d.note ?? ""} maxLength={300} onChange={(e) => set("note", e.target.value)} />
              </label>
              <label className="col-span-2 flex items-end gap-2 pb-2">
                <input type="checkbox" checked={d.dispenseAsWritten} onChange={(e) => set("dispenseAsWritten", e.target.checked)} /> Dispense as written
              </label>
            </div>

            {(blocks.length > 0 || warns.length > 0) && (
              <div className="mt-3 space-y-1.5">
                {blocks.map((b) => <p key={b.text} className="rounded-md border border-danger/30 bg-danger-soft px-2.5 py-1.5 text-danger">⛔ {b.text}</p>)}
                {warns.map((w) => (
                  <label key={w.text} className="flex items-start gap-2 rounded-md border border-warn/40 bg-warn-soft px-2.5 py-1.5 text-warn">
                    <input type="checkbox" className="mt-0.5" checked={accepted.includes(w.text)} onChange={(e) => setAccepted((cur) => (e.target.checked ? [...cur, w.text] : cur.filter((x) => x !== w.text)))} />
                    <span>⚠ {w.text}. <span className="text-[11.5px]">Tick to confirm you&apos;ve considered it.</span></span>
                  </label>
                ))}
              </div>
            )}
            {error && <p className="mt-3 text-danger">{error}</p>}
            <div className="mt-4 flex items-center gap-2">
              <button className="btn btn-sm" onClick={() => { setD(null); setIssues([]); setAccepted([]); setError(null); }}>← Rx list</button>
              <span className="ml-auto text-[12px] text-muted">{d.schedule ? `Quantity prints as ${dispenseLabel(d)}` : ""}</span>
              <button className="btn btn-sm" onClick={props.onClose}>Cancel</button>
              <button className="btn btn-primary btn-sm" disabled={pending || !providerId || blocks.length > 0 || !allAccepted || !d.drug.trim() || !d.sig.trim()} onClick={write}>Write and print</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
