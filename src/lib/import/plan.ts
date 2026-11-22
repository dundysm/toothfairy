/*
 * Import planner: parsed export files -> validated records + a list of
 * problems. Pure (no database): the writer (src/db/importer.ts) runs the same
 * plan for "Check" (dry run) and "Import", so what the check promises is what
 * the import does.
 */

import { ENTITIES, missingRequired, type EntityKey } from "./fields";
import {
  formatPhone,
  guessCategory,
  parseApptStatus,
  parseArea,
  parseBool,
  parseDate,
  parseIntervalMonths,
  parseLedger,
  parseMethod,
  parseMoney,
  parseOrdinal,
  parsePatientStatus,
  parseProcStatus,
  parseRelationship,
  parseSex,
  parseSurfaces,
  parseTime,
  parseTooth,
  providerKind,
  standardRecallType,
  type ApptStatus,
  type LedgerKind,
} from "./normalize";

export type ParsedFile = { headers: string[]; rows: string[][]; mapping: Record<string, number | null> };

/** What's already in the database, so references can resolve to it. */
export type Existing = {
  providerAbbrs: string[]; // existing providers' short IDs (matched case-insensitively)
  codes: string[]; // procedure codes already in the library
  chartNos: string[];
  /** IDs brought in by earlier (not undone) imports, by entity. */
  importedPatients: string[];
  importedProviders: string[];
};

export type Issue = { entity: EntityKey | "general"; message: string; lines: number[]; count: number };

export type ProviderRec = { ext: string; firstName: string; lastName: string; kind: "dentist" | "hygienist" | "assistant"; npi: string | null; line: number; matchesExisting: boolean };
export type PatientRec = {
  ext: string;
  chartNo: string;
  firstName: string;
  lastName: string;
  preferredName: string | null;
  birthDate: string | null;
  sex: "M" | "F" | "X" | "U";
  phone: string | null;
  email: string | null;
  address1: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  guarantorExt: string; // head of the family (themself if none)
  providerExt: string | null;
  status: "active" | "inactive" | "archived" | "deceased";
  medicalAlerts: string | null;
  allergies: string | null;
  notes: string | null;
  textOk: boolean;
  balanceCents: number | null;
};
export type CoverageRec = {
  patientExt: string;
  ordinal: 1 | 2;
  carrier: string;
  payerId: string | null;
  groupNumber: string | null;
  groupName: string | null;
  employer: string | null;
  subscriberExt: string;
  memberId: string | null;
  relationship: "self" | "spouse" | "child" | "other";
  annualMaxCents: number | null;
  deductibleCents: number | null;
  coverage: Record<string, number> | null; // null = use defaults
};
export type CodeRec = { code: string; description: string; abbr: string; category: ReturnType<typeof guessCategory>; area: "mouth" | "tooth" | "surface" | "quadrant" | "arch"; feeCents: number | null; isNew: boolean };
export type ProcRec = {
  patientExt: string;
  date: string;
  code: string;
  status: "completed" | "planned" | "existing" | "condition";
  tooth: string | null;
  surfaces: string | null;
  area: "UR" | "UL" | "LL" | "LR" | "U" | "L" | null;
  providerExt: string | null;
  feeCents: number;
  note: string | null;
};
export type ApptRec = { patientExt: string; date: string; startMin: number; durationMin: number; operatory: string; providerExt: string | null; status: ApptStatus; reason: string | null };
export type LedgerRec = { patientExt: string; date: string; kind: LedgerKind; amountCents: number; description: string; method: string | null; reference: string | null; providerExt: string | null };
export type BalanceRec = { guarantorExt: string; current: number; d31: number; d61: number; d91: number };
export type RecallRec = { patientExt: string; typeName: string; standard: boolean; intervalMonths: number; due: string };
export type NoteRec = { patientExt: string; date: string; body: string; author: string | null };

export type Plan = {
  providers: ProviderRec[];
  patients: PatientRec[];
  coverage: CoverageRec[];
  codes: CodeRec[];
  procedures: ProcRec[];
  appointments: ApptRec[];
  ledger: LedgerRec[];
  balances: BalanceRec[];
  recalls: RecallRec[];
  notes: NoteRec[];
  operatories: string[];
  ledgerMode: "history" | "balance" | "none";
  errors: Issue[];
  warnings: Issue[];
  counts: Record<string, { rows: number; ok: number }>;
};

class Issues {
  private map = new Map<string, Issue>();
  add(entity: Issue["entity"], message: string, line: number | null) {
    const key = `${entity}|${message}`;
    const cur = this.map.get(key) ?? { entity, message, lines: [], count: 0 };
    cur.count++;
    if (line != null && cur.lines.length < 25) cur.lines.push(line);
    this.map.set(key, cur);
  }
  list() {
    return [...this.map.values()];
  }
}

const blank = (s: string) => (s.trim() === "" ? null : s.trim());

export function buildPlan(files: Partial<Record<EntityKey, ParsedFile>>, existing: Existing, today: string): Plan {
  const errors = new Issues();
  const warnings = new Issues();
  const counts: Plan["counts"] = {};
  const plan: Plan = { providers: [], patients: [], coverage: [], codes: [], procedures: [], appointments: [], ledger: [], balances: [], recalls: [], notes: [], operatories: [], ledgerMode: "none", errors: [], warnings: [], counts };

  // rows of one file, with a field getter; files missing a required column are reported and skipped
  const each = (entity: EntityKey, fn: (get: (field: string) => string, line: number) => boolean) => {
    const file = files[entity];
    if (!file) return;
    const missing = missingRequired(entity, file.mapping);
    if (missing.length) {
      errors.add(entity, `Match these columns before importing: ${missing.join(", ")}`, null);
      return;
    }
    counts[entity] = { rows: file.rows.length, ok: 0 };
    file.rows.forEach((row, i) => {
      const get = (field: string) => {
        const idx = file.mapping[field];
        return idx == null ? "" : (row[idx] ?? "");
      };
      if (fn(get, i + 2)) counts[entity].ok++;
    });
  };
  const date = (entity: EntityKey, label: string, raw: string, line: number, required: boolean) => {
    const d = parseDate(raw, today);
    if (d === "invalid") {
      (required ? errors : warnings).add(entity, `${label} isn't a date we can read${required ? "" : " (left blank)"}`, line);
      return null;
    }
    if (d == null && required) errors.add(entity, `${label} is missing`, line);
    return d;
  };
  const money = (entity: EntityKey, label: string, raw: string, line: number) => {
    const m = parseMoney(raw);
    if (m === "invalid") {
      warnings.add(entity, `${label} isn't an amount (left blank)`, line);
      return null;
    }
    return m;
  };

  // ---- providers
  const providerExts = new Set(existing.importedProviders.map((x) => x.toUpperCase()));
  for (const a of existing.providerAbbrs) providerExts.add(a.toUpperCase());
  each("providers", (get, line) => {
    const ext = blank(get("id"));
    const first = blank(get("first"));
    const last = blank(get("last"));
    if (!ext || !first || !last) {
      errors.add("providers", "Provider ID, first and last name are required", line);
      return false;
    }
    const key = ext.toUpperCase();
    if (plan.providers.some((p) => p.ext.toUpperCase() === key)) {
      errors.add("providers", "The same provider ID appears twice", line);
      return false;
    }
    if (existing.importedProviders.some((x) => x.toUpperCase() === key)) {
      warnings.add("providers", "Already imported earlier; kept as is", line);
      return true;
    }
    const matchesExisting = existing.providerAbbrs.some((x) => x.toUpperCase() === key);
    if (matchesExisting) warnings.add("providers", "Matches a provider already set up here (same ID); linked instead of created", line);
    const npi = blank(get("npi"));
    plan.providers.push({ ext, firstName: first, lastName: last, kind: providerKind(get("type"), ext), npi: npi && /^\d{10}$/.test(npi) ? npi : null, line, matchesExisting });
    if (npi && !/^\d{10}$/.test(npi)) warnings.add("providers", "NPI isn't 10 digits (left blank)", line);
    providerExts.add(key);
    return true;
  });
  const providerRef = (entity: EntityKey, raw: string, line: number) => {
    const v = blank(raw);
    if (!v) return null;
    if (!providerExts.has(v.toUpperCase())) {
      warnings.add(entity, `Provider "${v}" isn't in the providers file or set up here (the patient's own provider is used)`, line);
      return null;
    }
    return v.toUpperCase();
  };

  // ---- patients
  const known = new Set(existing.importedPatients);
  const chartSeen = new Set(existing.chartNos);
  const rawGuar = new Map<string, string | null>();
  each("patients", (get, line) => {
    const ext = blank(get("id"));
    const first = blank(get("first"));
    const last = blank(get("last"));
    if (!ext || !first || !last) {
      errors.add("patients", "Patient ID, first and last name are required", line);
      return false;
    }
    if (plan.patients.some((p) => p.ext === ext)) {
      errors.add("patients", "The same patient ID appears twice", line);
      return false;
    }
    if (existing.importedPatients.includes(ext)) {
      warnings.add("patients", "Already imported earlier; skipped", line);
      return true;
    }
    const chartNo = blank(get("chart")) ?? ext;
    if (chartSeen.has(chartNo)) {
      errors.add("patients", `Chart number is already used${existing.chartNos.includes(chartNo) ? " by a patient here" : " in this file"}`, line);
      return false;
    }
    chartSeen.add(chartNo);
    const status = parsePatientStatus(get("status"));
    if (!status) warnings.add("patients", `Unknown status "${get("status")}" (imported as active)`, line);
    const email = blank(get("email"));
    const goodEmail = email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
    if (email && !goodEmail) warnings.add("patients", "Email doesn't look valid (left blank)", line);
    const street = [blank(get("address1")), blank(get("address2"))].filter(Boolean).join(", ") || null;
    const bal = money("patients", "Family balance", get("balance"), line);
    plan.patients.push({
      ext,
      chartNo,
      firstName: first,
      lastName: last,
      preferredName: blank(get("preferred")),
      birthDate: date("patients", "Birth date", get("birthdate"), line, false),
      sex: parseSex(get("sex")),
      phone: formatPhone(get("cell")) ?? formatPhone(get("home_phone")) ?? formatPhone(get("work_phone")),
      email: goodEmail,
      address1: street,
      city: blank(get("city")),
      state: blank(get("state"))?.toUpperCase().slice(0, 2) ?? null,
      zip: blank(get("zip")),
      guarantorExt: ext,
      providerExt: providerRef("patients", get("provider"), line),
      status: status ?? "active",
      medicalAlerts: blank(get("medical_alert")),
      allergies: blank(get("allergies")),
      notes: blank(get("notes")),
      textOk: parseBool(get("text_ok")) ?? false,
      balanceCents: bal,
    });
    rawGuar.set(ext, blank(get("guarantor")));
    known.add(ext);
    return true;
  });
  // families: point everyone at the head of their account (flatten chains, break loops)
  for (const p of plan.patients) {
    let cur = p.ext;
    const seen = new Set<string>();
    for (;;) {
      const g = rawGuar.get(cur);
      if (!g || g === cur) break;
      if (seen.has(g)) {
        warnings.add("patients", "Guarantors point at each other in a loop; made this person their own guarantor", null);
        cur = p.ext;
        break;
      }
      seen.add(cur);
      if (!rawGuar.has(g)) {
        if (existing.importedPatients.includes(g)) cur = g;
        else warnings.add("patients", `Guarantor "${g}" isn't in the patients file; made them their own guarantor`, null);
        break;
      }
      cur = g;
    }
    p.guarantorExt = cur;
  }
  const patientRef = (entity: EntityKey, raw: string, line: number) => {
    const v = blank(raw);
    if (!v) {
      errors.add(entity, "Patient ID is missing", line);
      return null;
    }
    if (!known.has(v)) {
      errors.add(entity, "Patient ID isn't in the patients file", line);
      return null;
    }
    return v;
  };

  // ---- insurance
  each("insurance", (get, line) => {
    const patientExt = patientRef("insurance", get("patient"), line);
    const carrier = blank(get("carrier"));
    if (!patientExt) return false;
    if (!carrier) {
      errors.add("insurance", "Carrier name is missing", line);
      return false;
    }
    const ordinal = parseOrdinal(get("ordinal"));
    if (!ordinal) {
      warnings.add("insurance", `Coverage order "${get("ordinal")}" isn't primary or secondary; skipped`, line);
      return false;
    }
    if (plan.coverage.some((c) => c.patientExt === patientExt && c.ordinal === ordinal)) {
      warnings.add("insurance", "Patient already has this coverage level earlier in the file; skipped", line);
      return false;
    }
    let subscriberExt = blank(get("subscriber")) ?? patientExt;
    if (!known.has(subscriberExt)) {
      warnings.add("insurance", "Subscriber isn't in the patients file; the patient is used as subscriber", line);
      subscriberExt = patientExt;
    }
    const pct = (raw: string) => {
      const n = Number(raw.replace("%", "").trim());
      return raw.trim() !== "" && Number.isFinite(n) && n >= 0 && n <= 100 ? Math.round(n) : null;
    };
    const prev = pct(get("pct_preventive"));
    const basic = pct(get("pct_basic"));
    const major = pct(get("pct_major"));
    const coverage =
      prev == null && basic == null && major == null
        ? null
        : {
            diagnostic: prev ?? 100,
            preventive: prev ?? 100,
            restorative: basic ?? 80,
            endodontics: basic ?? 80,
            periodontics: basic ?? 80,
            oral_surgery: basic ?? 80,
            prosthodontics: major ?? 50,
          };
    if (!coverage) warnings.add("insurance", "No coverage percentages; plans get 100/80/50 (preventive/basic/major) — review each plan", null);
    plan.coverage.push({
      patientExt,
      ordinal,
      carrier,
      payerId: blank(get("payer_id")),
      groupNumber: blank(get("group_number")),
      groupName: blank(get("group_name")),
      employer: blank(get("employer")),
      subscriberExt,
      memberId: blank(get("member_id")),
      relationship: subscriberExt === patientExt ? "self" : parseRelationship(get("relationship")),
      annualMaxCents: money("insurance", "Annual maximum", get("annual_max"), line),
      deductibleCents: money("insurance", "Deductible", get("deductible"), line),
      coverage,
    });
    return true;
  });

  // ---- codes (fee schedule file, then any code used by procedures)
  const codeMap = new Map<string, CodeRec>();
  const existingCodes = new Set(existing.codes);
  each("fees", (get, line) => {
    const code = blank(get("code"))?.toUpperCase();
    if (!code) {
      errors.add("fees", "Code is missing", line);
      return false;
    }
    const fee = money("fees", "Fee", get("fee"), line);
    if (fee == null || fee < 0) {
      errors.add("fees", "Fee is missing or negative", line);
      return false;
    }
    codeMap.set(code, {
      code,
      description: blank(get("description")) ?? `Imported code ${code}`,
      abbr: blank(get("abbr")) ?? code,
      category: guessCategory(code),
      area: "mouth",
      feeCents: fee,
      isNew: !existingCodes.has(code),
    });
    return true;
  });

  // ---- procedures
  each("procedures", (get, line) => {
    const patientExt = patientRef("procedures", get("patient"), line);
    const d = date("procedures", "Date", get("date"), line, true);
    const code = blank(get("code"))?.toUpperCase();
    const st = parseProcStatus(get("status"));
    if (!patientExt || !d) return false;
    if (!code) {
      errors.add("procedures", "Code is missing", line);
      return false;
    }
    if (st === "skip") {
      warnings.add("procedures", "Marked deleted in the old system; not imported", line);
      return false;
    }
    if (!st) {
      errors.add("procedures", `Unknown status "${get("status")}"`, line);
      return false;
    }
    let tooth = parseTooth(get("tooth"));
    if (tooth === "invalid") {
      warnings.add("procedures", `Tooth "${get("tooth")}" isn't 1-32 or A-T (supernumerary?); kept without a tooth`, line);
      tooth = null;
    }
    let area = parseArea(get("area"));
    if (area === "invalid") {
      warnings.add("procedures", `Quadrant/arch "${get("area")}" not recognized; left blank`, line);
      area = null;
    }
    const surfaces = parseSurfaces(get("surfaces"));
    const fee = money("procedures", "Fee", get("fee"), line);
    if (!codeMap.has(code)) {
      codeMap.set(code, {
        code,
        description: blank(get("description")) ?? `Imported code ${code}`,
        abbr: code,
        category: guessCategory(code),
        area: surfaces ? "surface" : tooth ? "tooth" : area && area.length === 2 ? "quadrant" : area ? "arch" : "mouth",
        feeCents: null,
        isNew: !existingCodes.has(code),
      });
    }
    const c = codeMap.get(code)!;
    if (c.isNew && c.area === "mouth" && (tooth || surfaces)) c.area = surfaces ? "surface" : "tooth";
    plan.procedures.push({
      patientExt,
      date: d,
      code,
      status: st.status,
      tooth,
      surfaces,
      area,
      providerExt: providerRef("procedures", get("provider"), line),
      feeCents: fee ?? c.feeCents ?? 0,
      note: st.referred ? "Referred out (from the old system)" : null,
    });
    return true;
  });
  plan.codes = [...codeMap.values()];
  const newCodes = plan.codes.filter((c) => c.isNew).length;
  if (newCodes) warnings.add("general", `${newCodes} procedure code${newCodes === 1 ? "" : "s"} will be added to your code list (check descriptions; production needs the licensed CDT file)`, null);

  // ---- appointments
  const ops = new Set<string>();
  each("appointments", (get, line) => {
    const patientExt = patientRef("appointments", get("patient"), line);
    const d = date("appointments", "Date", get("date"), line, true);
    const t = parseTime(get("time"));
    if (!patientExt || !d) return false;
    if (t == null || t === "invalid") {
      errors.add("appointments", "Start time is missing or unreadable", line);
      return false;
    }
    let dur: number | null = null;
    const len = blank(get("length"));
    if (len) {
      const n = Number(len);
      if (Number.isInteger(n) && n >= 5 && n <= 480) dur = n;
      else warnings.add("appointments", `Length "${len}" isn't 5-480 minutes`, line);
    }
    if (dur == null) {
      const end = parseTime(get("end_time"));
      if (typeof end === "number" && end > t) dur = end - t;
    }
    if (dur == null) {
      warnings.add("appointments", "No length; booked for 30 minutes", line);
      dur = 30;
    }
    const st = parseApptStatus(get("status"), d, today);
    if (!st) warnings.add("appointments", `Status "${get("status")}" not recognized (scheduled if upcoming, complete if past)`, line);
    const op = blank(get("operatory")) ?? "Imported";
    if (!blank(get("operatory"))) warnings.add("appointments", 'No operatory; put in a chair named "Imported"', line);
    ops.add(op);
    plan.appointments.push({
      patientExt,
      date: d,
      startMin: t,
      durationMin: dur,
      operatory: op,
      providerExt: providerRef("appointments", get("provider"), line),
      status: st ?? (d < today ? "complete" : "scheduled"),
      reason: blank(get("reason")),
    });
    return true;
  });
  plan.operatories = [...ops];
  if (plan.appointments.length && !providerExts.size) errors.add("general", "Appointments need a provider: include the providers file", null);

  // ---- money: full ledger history or balance forward
  if (files.ledger && files.balances) errors.add("general", "Upload either ledger history or balances, not both — they would count every balance twice", null);
  plan.ledgerMode = files.ledger ? "history" : files.balances ? "balance" : "none";
  if (plan.ledgerMode === "none" && plan.patients.length) warnings.add("general", "No ledger or balances file: every account starts at $0.00", null);
  each("ledger", (get, line) => {
    const patientExt = patientRef("ledger", get("patient"), line);
    const d = date("ledger", "Date", get("date"), line, true);
    const amt = parseMoney(get("amount"));
    if (!patientExt || !d) return false;
    if (amt == null || amt === "invalid") {
      errors.add("ledger", "Amount is missing or unreadable", line);
      return false;
    }
    if (amt === 0) {
      warnings.add("ledger", "Zero amount; skipped", line);
      return false;
    }
    const parsed = parseLedger(get("type"), amt);
    if (!parsed) {
      errors.add("ledger", `Unknown transaction type "${get("type")}"`, line);
      return false;
    }
    const isPay = parsed.kind === "payment" || parsed.kind === "insurance_payment";
    plan.ledger.push({
      patientExt,
      date: d,
      kind: parsed.kind,
      amountCents: parsed.amountCents,
      description: blank(get("description")) ?? defaultDescription(parsed.kind, parsed.amountCents),
      method: isPay || parsed.kind === "refund" ? parseMethod(get("method"), get("type")) : null,
      reference: blank(get("reference")),
      providerExt: providerRef("ledger", get("provider"), line),
    });
    return true;
  });
  each("balances", (get, line) => {
    const v = blank(get("guarantor"));
    if (!v || !known.has(v)) {
      errors.add("balances", v ? "Account isn't in the patients file" : "Account ID is missing", line);
      return false;
    }
    const head = plan.patients.find((p) => p.ext === v)?.guarantorExt ?? v;
    if (head !== v) warnings.add("balances", "Balance is on a family member, not the guarantor; moved to the guarantor's account", line);
    const b = { current: 0, d31: 0, d61: 0, d91: 0 };
    for (const k of ["current", "d31", "d61", "d91"] as const) {
      const m = money("balances", "Aging bucket", get(k), line);
      b[k] = m ?? 0;
    }
    const total = money("balances", "Total", get("total"), line);
    if (total != null && total !== b.current + b.d31 + b.d61 + b.d91) warnings.add("balances", "Buckets don't add up to the total; the buckets were used", line);
    const existingRow = plan.balances.find((x) => x.guarantorExt === head);
    if (existingRow) {
      existingRow.current += b.current;
      existingRow.d31 += b.d31;
      existingRow.d61 += b.d61;
      existingRow.d91 += b.d91;
    } else plan.balances.push({ guarantorExt: head, ...b });
    return true;
  });

  // ---- recall
  each("recall", (get, line) => {
    const patientExt = patientRef("recall", get("patient"), line);
    const due = date("recall", "Due date", get("due"), line, true);
    const typeRaw = blank(get("type"));
    if (!patientExt || !due) return false;
    if (!typeRaw) {
      errors.add("recall", "Recall type is missing", line);
      return false;
    }
    const std = standardRecallType(typeRaw);
    const interval = parseIntervalMonths(get("interval"));
    if (!std) warnings.add("recall", `"${typeRaw}" isn't a standard recall; a new recall type is created for it (add its procedure codes on Recall types)`, line);
    const typeName = std ?? typeRaw;
    if (plan.recalls.some((r) => r.patientExt === patientExt && r.typeName === typeName)) {
      warnings.add("recall", "Same patient and recall twice; the later row wins", line);
      plan.recalls = plan.recalls.filter((r) => !(r.patientExt === patientExt && r.typeName === typeName));
    }
    plan.recalls.push({ patientExt, typeName, standard: !!std, intervalMonths: interval ?? 6, due });
    return true;
  });

  // ---- notes
  each("notes", (get, line) => {
    const patientExt = patientRef("notes", get("patient"), line);
    const d = date("notes", "Date", get("date"), line, true);
    const body = get("text").trim();
    if (!patientExt || !d) return false;
    if (!body) {
      warnings.add("notes", "Empty note; skipped", line);
      return false;
    }
    plan.notes.push({ patientExt, date: d, body: body.slice(0, 20000), author: blank(get("author")) });
    return true;
  });

  // a file was uploaded for an entity with no patients to attach to
  if (!files.patients && (files.procedures || files.appointments || files.ledger || files.insurance || files.recall || files.notes) && !existing.importedPatients.length) {
    errors.add("general", "Upload the patients file — the other files refer to patients by their ID", null);
  }

  plan.errors = errors.list();
  plan.warnings = warnings.list();
  return plan;
}

function defaultDescription(kind: LedgerKind, cents: number) {
  if (kind === "payment") return "Patient payment (from old system)";
  if (kind === "insurance_payment") return "Insurance payment (from old system)";
  if (kind === "refund") return "Refund (from old system)";
  if (kind === "adjustment") return cents < 0 ? "Credit adjustment (from old system)" : "Charge adjustment (from old system)";
  return "Charge (from old system)";
}

export const ENTITY_ORDER: EntityKey[] = ["providers", "patients", "insurance", "fees", "procedures", "appointments", "ledger", "balances", "recall", "notes"];
export { ENTITIES };
