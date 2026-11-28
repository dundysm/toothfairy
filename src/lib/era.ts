import { carcText, GROUP_LABEL, type Cas, type RemitClaim, type RemitLine, type Remittance } from "./x12-835";
import { money } from "./money";

/*
 * Working out what an ERA posts. Pure: the remittance plus our claims in,
 * a per-claim plan out. A claim is "ready" only when every one of its lines
 * is accounted for and the numbers fit; anything unusual (reversals, a claim
 * we don't have, a line not on our claim, negative adjustments) is left for
 * a person, with the reason.
 *
 * Per line: paid = SVC03; write-off = CO + PI adjustments (the patient can't
 * be billed for them); deductible = PR-1; patient share = all PR. OA lines
 * (e.g. OA-23, paid by the prior payer) are shown but not written off.
 */

export type OurLine = { id: number; code: string; serviceDate: string | null; feeCents: number; priorPaidCents: number | null };
export type OurClaim = {
  id: number;
  kind: "claim" | "predetermination";
  status: string;
  ordinal: number;
  remittanceId: number | null;
  patientName: string;
  totalFeeCents: number;
  carrierName?: string;
  carrierPayerId?: string | null;
  lines: OurLine[];
  /** a replaced claim: what's still posted from the payer, whether it was taken back, and the claim that replaced it */
  standingPaidCents?: number;
  recoupedOn?: string | null;
  recoupRemittanceId?: number | null;
  replacedBy?: number | null;
};

export type PlannedLine = {
  lineId: number;
  code: string;
  feeCents: number;
  paidCents: number;
  writeoffCents: number;
  deductibleCents: number;
  patientCents: number;
  denialReason: string | null;
  adjustments: Cas[];
  remarks: string[];
};

export type ClaimPlan = {
  index: number;
  remit: RemitClaim;
  claimId: number | null;
  patientName: string;
  state: "ready" | "posted_here" | "posted_before" | "attention";
  /** post = an ordinary payment on the claim; recoup = the payer taking back what it paid on a replaced claim */
  action: "post" | "recoup";
  problem: string | null;
  warnings: string[];
  lines: PlannedLine[];
  paidCents: number;
  writeoffCents: number;
};

const sum = (cas: Cas[], pred: (c: Cas) => boolean) => cas.filter(pred).reduce((a, c) => a + c.cents, 0);

export function denialText(cas: Cas[]) {
  // the reason it was denied, not the routine contract write-off or cost sharing next to it
  const reasons = cas.filter((c) => c.reason !== "45" && !(c.group === "PR" && ["1", "2", "3"].includes(c.reason)));
  const list = reasons.length ? reasons : cas;
  if (!list.length) return "Denied by the payer";
  return list.map((c) => `${c.group}-${c.reason}: ${carcText(c.reason)}`).join("; ");
}

function planLine(our: OurLine, rl: { paidCents: number; adjustments: Cas[]; remarks: string[] }) {
  const writeoff = sum(rl.adjustments, (c) => c.group === "CO" || c.group === "PI");
  const deductible = sum(rl.adjustments, (c) => c.group === "PR" && c.reason === "1");
  const patient = sum(rl.adjustments, (c) => c.group === "PR");
  return {
    lineId: our.id,
    code: our.code,
    feeCents: our.feeCents,
    paidCents: rl.paidCents,
    writeoffCents: writeoff,
    deductibleCents: deductible,
    patientCents: patient,
    denialReason: rl.paidCents === 0 ? denialText(rl.adjustments) : null,
    adjustments: rl.adjustments,
    remarks: rl.remarks,
  };
}

function matchLines(rc: RemitClaim, ours: OurLine[]): { pairs: [OurLine, RemitLine][]; problem: string | null } {
  const free = new Set(ours.map((l) => l.id));
  const pairs: [OurLine, RemitLine][] = [];
  for (const rl of rc.lines) {
    let hit: OurLine | undefined;
    if (rl.lineControl && /^\d+$/.test(rl.lineControl)) hit = ours.find((l) => l.id === Number(rl.lineControl) && free.has(l.id));
    if (!hit) {
      const date = rl.serviceDate ?? rc.statementDate;
      const codes = [rl.submittedCode, rl.code].filter(Boolean);
      const candidates = ours.filter((l) => free.has(l.id) && codes.includes(l.code) && (!date || !l.serviceDate || l.serviceDate === date));
      hit = candidates.find((l) => l.feeCents === rl.chargeCents) ?? candidates[0];
    }
    if (!hit) return { pairs, problem: `${rl.submittedCode ?? rl.code} (${money(rl.chargeCents)}) isn't on this claim — post it by hand` };
    free.delete(hit.id);
    pairs.push([hit, rl]);
  }
  if (free.size) {
    const left = ours.filter((l) => free.has(l.id)).map((l) => l.code);
    return { pairs, problem: `The payer left out ${left.join(", ")} — post this claim by hand` };
  }
  return { pairs, problem: null };
}

export function planClaim(index: number, rc: RemitClaim, ours: Map<number, OurClaim>, remittanceId: number | null, payerId: string | null = null): ClaimPlan {
  const name = rc.patient ? `${rc.patient.firstName} ${rc.patient.lastName}`.trim() : "";
  const base: ClaimPlan = { index, remit: rc, claimId: null, patientName: name, state: "attention", action: "post", problem: null, warnings: [], lines: [], paidCents: rc.paidCents, writeoffCents: 0 };
  const id = /^\d+$/.test(rc.patientControl) ? Number(rc.patientControl) : null;
  const c = id != null ? ours.get(id) : undefined;
  if (!c) return { ...base, problem: `No claim #${rc.patientControl} in Toothfairy — it may have been sent from another system` };
  const out: ClaimPlan = { ...base, claimId: c.id, patientName: c.patientName };
  if (c.remittanceId != null && c.remittanceId === remittanceId) return { ...out, state: "posted_here" };
  if (c.kind !== "claim") return { ...out, problem: "This is a pre-authorization — record the result on the claim" };
  if (rc.status === "22" && c.status === "replaced") {
    // reversal of a claim a corrected claim replaced: the payer takes its money back and pays the correction
    const by = c.replacedBy ? ` (replaced by corrected claim #${c.replacedBy})` : "";
    if (c.recoupedOn) return { ...out, action: "recoup", state: c.recoupRemittanceId === remittanceId ? "posted_here" : "posted_before" };
    const standing = c.standingPaidCents ?? 0;
    if (standing <= 0) return { ...out, action: "recoup", problem: `The payer is taking back ${money(-rc.paidCents)} on claim #${c.id}${by}, but nothing paid is posted on it — check it by hand` };
    if (-rc.paidCents !== standing) return { ...out, action: "recoup", problem: `The payer is taking back ${money(-rc.paidCents)} on claim #${c.id}${by}, but ${money(standing)} was posted — take it back by hand` };
    return { ...out, action: "recoup", state: "ready", warnings: [`Takes back the ${money(standing)} paid on claim #${c.id}${by}, with its write-off`], paidCents: rc.paidCents };
  }
  if (rc.status === "22") return { ...out, problem: "The payer is taking back an earlier payment on this claim — undo that payment and post the correction by hand" };
  if (c.status === "replaced") return { ...out, problem: `Claim #${c.id} was replaced by ${c.replacedBy ? `corrected claim #${c.replacedBy}` : "a corrected claim"} — post this by hand` };
  if (c.status === "paid" || c.status === "denied") return { ...out, state: "posted_before" };
  if (c.status === "void") return { ...out, problem: "This claim was voided in Toothfairy" };
  if (c.status === "draft") return { ...out, problem: "This claim is still marked as not sent — mark it sent, then post" };
  if (rc.paidCents < 0 || rc.lines.some((l) => l.paidCents < 0)) return { ...out, problem: "Negative payment — post it by hand" };

  const warnings: string[] = [];
  if (payerId && c.carrierPayerId && payerId.toUpperCase() !== c.carrierPayerId.toUpperCase()) warnings.push(`Claim #${c.id} was sent to ${c.carrierName ?? "another carrier"} (payer ID ${c.carrierPayerId}), not payer ${payerId}`);
  if (rc.chargeCents !== c.totalFeeCents) warnings.push(`Payer shows ${money(rc.chargeCents)} billed; the claim is ${money(c.totalFeeCents)}`);
  if (c.ordinal === 1 && rc.status === "2") warnings.push("The payer processed this as secondary");
  if (c.ordinal === 2 && rc.status === "1") warnings.push("The payer processed this as primary");
  if (["19", "20", "21"].includes(rc.status)) warnings.push("The payer forwarded this claim to another insurer");

  let lines: PlannedLine[];
  const claimCas = rc.adjustments;
  if (!rc.lines.length) {
    // claim-level only: fine for a one-line claim, or a denial of the whole claim
    if (c.lines.length === 1) lines = [planLine(c.lines[0], { paidCents: rc.paidCents, adjustments: claimCas, remarks: rc.remarks })];
    else if (rc.status === "4" && rc.paidCents === 0) lines = c.lines.map((l) => ({ ...planLine(l, { paidCents: 0, adjustments: [], remarks: rc.remarks }), denialReason: denialText(claimCas) }));
    else return { ...out, warnings, problem: "The payer paid the claim as a whole, not line by line — post it by hand" };
  } else {
    const m = matchLines(rc, c.lines);
    if (m.problem) return { ...out, warnings, problem: m.problem };
    if (claimCas.some((x) => x.group === "CO" || x.group === "PI" || x.group === "PR")) {
      if (m.pairs.length !== 1) return { ...out, warnings, problem: "The payer put adjustments on the claim rather than its lines — post it by hand" };
      m.pairs[0][1] = { ...m.pairs[0][1], adjustments: [...m.pairs[0][1].adjustments, ...claimCas] };
    }
    lines = m.pairs.map(([our, rl]) => planLine(our, rl));
  }
  for (const l of lines) {
    if (l.writeoffCents < 0) return { ...out, warnings, lines, problem: `${l.code}: the payer reversed a write-off — post it by hand` };
    const our = c.lines.find((x) => x.id === l.lineId)!;
    if (l.paidCents + l.writeoffCents + (our.priorPaidCents ?? 0) > l.feeCents) return { ...out, warnings, lines, problem: `${l.code}: paid plus write-off is more than its ${money(l.feeCents)} fee — check it by hand` };
  }
  const paid = lines.reduce((a, l) => a + l.paidCents, 0);
  if (paid !== rc.paidCents) warnings.push(`Lines add up to ${money(paid)}; the payer's claim total is ${money(rc.paidCents)}`);
  return { ...out, state: "ready", warnings, lines, paidCents: paid, writeoffCents: lines.reduce((a, l) => a + l.writeoffCents, 0) };
}

export function planRemittance(r: Pick<Remittance, "claims" | "providerAdjustments" | "paymentCents"> & { payerId?: string | null }, ours: Map<number, OurClaim>, remittanceId: number | null) {
  const claims = r.claims.map((rc, i) => planClaim(i, rc, ours, remittanceId, r.payerId ?? null));
  const claimTotal = r.claims.reduce((a, c) => a + c.paidCents, 0);
  const plbTotal = r.providerAdjustments.reduce((a, p) => a + p.cents, 0);
  return {
    claims,
    ready: claims.filter((c) => c.state === "ready"),
    claimTotalCents: claimTotal,
    providerAdjustmentCents: plbTotal,
    /** the payment should equal what the claims paid less provider-level adjustments */
    balances: claimTotal - plbTotal === r.paymentCents,
  };
}

/** What a remittance line says, for showing it (also for claims already posted). */
export function remitLineSummary(rl: RemitLine) {
  return {
    code: rl.submittedCode ?? rl.code,
    feeCents: rl.chargeCents,
    paidCents: rl.paidCents,
    writeoffCents: sum(rl.adjustments, (c) => c.group === "CO" || c.group === "PI"),
    deductibleCents: sum(rl.adjustments, (c) => c.group === "PR" && c.reason === "1"),
    patientCents: sum(rl.adjustments, (c) => c.group === "PR"),
    denialReason: rl.paidCents === 0 ? denialText(rl.adjustments) : null,
    adjustments: rl.adjustments,
    remarks: rl.remarks,
  };
}

export const adjLabel = (c: Cas) => `${c.group}-${c.reason} ${GROUP_LABEL[c.group] ?? ""}: ${carcText(c.reason)}`;
