/*
 * Custom report builder: what can be reported on (sources and their fields),
 * how a report is described (a spec), and how values are shown and exported.
 * Pure and client-safe; the SQL behind each field lives in src/db/report-builder.ts.
 */

import { z } from "zod";
import { addDays, formatDate, minToLabel } from "./dates";
import { money } from "./money";
import type { Permission } from "./permissions";

export type FieldType = "text" | "number" | "money" | "date" | "time" | "enum" | "bool";
export type Option = { value: string; label: string };
export type FieldDef = { key: string; label: string; type: FieldType; options?: Option[] };
export type SourceMeta = {
  key: SourceKey;
  label: string;
  description: string;
  permission: Permission;
  fields: FieldDef[];
  defaultColumns: string[];
};

export const SOURCE_KEYS = ["patients", "appointments", "procedures", "ledger", "payments", "claims", "recalls"] as const;
export type SourceKey = (typeof SOURCE_KEYS)[number];

const opts = (...pairs: [string, string][]): Option[] => pairs.map(([value, label]) => ({ value, label }));
const MONTHS = opts(...(["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"].map((m, i) => [String(i + 1), m]) as [string, string][]));
const WEEKDAYS = opts(["1", "Monday"], ["2", "Tuesday"], ["3", "Wednesday"], ["4", "Thursday"], ["5", "Friday"], ["6", "Saturday"], ["0", "Sunday"]);
const PATIENT_STATUS = opts(["active", "Active"], ["inactive", "Inactive"], ["archived", "Archived"], ["deceased", "Deceased"]);
const APPT_STATUS = opts(["scheduled", "Scheduled"], ["confirmed", "Confirmed"], ["arrived", "Arrived"], ["seated", "Seated"], ["complete", "Complete"], ["broken", "Broken (no-show)"], ["cancelled", "Cancelled"]);
const PROVIDER_KIND = opts(["dentist", "Dentist"], ["hygienist", "Hygienist"], ["assistant", "Assistant"]);
const CATEGORIES = opts(
  ["diagnostic", "Diagnostic"],
  ["preventive", "Preventive"],
  ["restorative", "Restorative"],
  ["endodontics", "Endodontics"],
  ["periodontics", "Periodontics"],
  ["prosthodontics", "Prosthodontics"],
  ["oral_surgery", "Oral surgery"],
  ["orthodontics", "Orthodontics"],
  ["adjunctive", "Adjunctive"],
  ["condition", "Condition (finding)"],
);
const ROWS: FieldDef = { key: "_rows", label: "Number of rows", type: "number" };
const month = (key: string, of: string): FieldDef => ({ key, label: `${of} (month)`, type: "text" });

export const SOURCES: Record<SourceKey, SourceMeta> = {
  patients: {
    key: "patients",
    label: "Patients",
    description: "One row per patient: contact details, status, visits, balances, insurance.",
    permission: "patients.view",
    defaultColumns: ["chart_no", "name", "birth_date", "phone", "email", "status", "last_visit"],
    fields: [
      { key: "chart_no", label: "Chart #", type: "text" },
      { key: "name", label: "Name (last, first)", type: "text" },
      { key: "first_name", label: "First name", type: "text" },
      { key: "last_name", label: "Last name", type: "text" },
      { key: "preferred_name", label: "Preferred name", type: "text" },
      { key: "birth_date", label: "Birth date", type: "date" },
      { key: "birth_month", label: "Birthday month", type: "enum", options: MONTHS },
      { key: "age", label: "Age", type: "number" },
      { key: "sex", label: "Sex", type: "enum", options: opts(["F", "Female"], ["M", "Male"], ["X", "X"], ["U", "Unknown"]) },
      { key: "status", label: "Status", type: "enum", options: PATIENT_STATUS },
      { key: "phone", label: "Phone", type: "text" },
      { key: "email", label: "Email", type: "text" },
      { key: "address1", label: "Address", type: "text" },
      { key: "city", label: "City", type: "text" },
      { key: "state", label: "State", type: "text" },
      { key: "zip", label: "ZIP", type: "text" },
      { key: "text_ok", label: "Texts OK", type: "bool" },
      { key: "email_ok", label: "Email OK", type: "bool" },
      { key: "contact_pref", label: "Prefers", type: "enum", options: opts(["text", "Text"], ["email", "Email"], ["phone", "Phone"]) },
      { key: "provider", label: "Primary provider", type: "text" },
      { key: "guarantor", label: "Guarantor", type: "text" },
      { key: "is_guarantor", label: "Is the guarantor", type: "bool" },
      { key: "referral_source", label: "Referral source", type: "text" },
      { key: "medical_alerts", label: "Medical alerts", type: "text" },
      { key: "allergies", label: "Allergies", type: "text" },
      { key: "created_on", label: "Added on", type: "date" },
      month("created_month", "Added"),
      { key: "first_visit", label: "First visit", type: "date" },
      { key: "last_visit", label: "Last visit", type: "date" },
      { key: "next_appt", label: "Next appointment", type: "date" },
      { key: "own_balance", label: "Own balance", type: "money" },
      { key: "family_balance", label: "Family balance (guarantor)", type: "money" },
      { key: "carrier", label: "Primary insurance carrier", type: "text" },
      { key: "employer", label: "Primary insurance employer", type: "text" },
      { key: "has_insurance", label: "Has insurance", type: "bool" },
      ROWS,
    ],
  },
  appointments: {
    key: "appointments",
    label: "Appointments",
    description: "One row per appointment, any status.",
    permission: "schedule.view",
    defaultColumns: ["date", "start", "patient", "provider", "reason", "status"],
    fields: [
      { key: "date", label: "Date", type: "date" },
      month("month", "Date"),
      { key: "weekday", label: "Day of week", type: "enum", options: WEEKDAYS },
      { key: "start", label: "Start time", type: "time" },
      { key: "duration", label: "Length (min)", type: "number" },
      { key: "status", label: "Status", type: "enum", options: APPT_STATUS },
      { key: "reason", label: "Reason", type: "text" },
      { key: "provider", label: "Provider", type: "text" },
      { key: "provider_kind", label: "Provider type", type: "enum", options: PROVIDER_KIND },
      { key: "operatory", label: "Chair", type: "text" },
      { key: "patient", label: "Patient", type: "text" },
      { key: "chart_no", label: "Chart #", type: "text" },
      { key: "phone", label: "Phone", type: "text" },
      { key: "booked_on", label: "Booked on", type: "date" },
      { key: "source", label: "Booked by", type: "enum", options: opts(["staff", "Staff"], ["online", "Online booking"]) },
      { key: "recall_type", label: "Recall type", type: "text" },
      { key: "pending", label: "Online request waiting", type: "bool" },
      { key: "asap", label: "On the ASAP list", type: "bool" },
      ROWS,
    ],
  },
  procedures: {
    key: "procedures",
    label: "Procedures",
    description: "Charted procedures: completed work, treatment plans, existing work and findings.",
    permission: "chart.view",
    defaultColumns: ["completed_on", "patient", "code", "description", "tooth", "provider", "fee"],
    fields: [
      { key: "status", label: "Status", type: "enum", options: opts(["completed", "Completed"], ["planned", "Planned"], ["existing", "Existing / done elsewhere"], ["condition", "Condition"]) },
      { key: "completed_on", label: "Completed on", type: "date" },
      month("completed_month", "Completed"),
      { key: "code", label: "Code", type: "text" },
      { key: "description", label: "Description", type: "text" },
      { key: "category", label: "Category", type: "enum", options: CATEGORIES },
      { key: "tooth", label: "Tooth", type: "text" },
      { key: "surfaces", label: "Surfaces", type: "text" },
      { key: "provider", label: "Provider", type: "text" },
      { key: "provider_kind", label: "Provider type", type: "enum", options: PROVIDER_KIND },
      { key: "fee", label: "Fee", type: "money" },
      { key: "ins_estimate", label: "Insurance estimate", type: "money" },
      { key: "patient", label: "Patient", type: "text" },
      { key: "chart_no", label: "Chart #", type: "text" },
      { key: "plan_status", label: "Treatment plan status", type: "enum", options: opts(["proposed", "Proposed"], ["accepted", "Accepted"], ["rejected", "Declined"], ["completed", "Completed"]) },
      { key: "scheduled_on", label: "Booked for", type: "date" },
      { key: "entered_on", label: "Entered on", type: "date" },
      ROWS,
    ],
  },
  ledger: {
    key: "ledger",
    label: "Ledger transactions",
    description: "Charges, payments, insurance payments, adjustments and refunds posted to patient accounts.",
    permission: "ledger.view",
    defaultColumns: ["posted_on", "patient", "kind", "description", "amount"],
    fields: [
      { key: "posted_on", label: "Posted on", type: "date" },
      month("month", "Posted"),
      {
        key: "kind",
        label: "Type",
        type: "enum",
        options: opts(["charge", "Charge"], ["payment", "Patient payment"], ["insurance_payment", "Insurance payment"], ["adjustment", "Adjustment"], ["refund", "Refund"]),
      },
      { key: "amount", label: "Amount", type: "money" },
      { key: "description", label: "Description", type: "text" },
      { key: "method", label: "Method", type: "text" },
      { key: "reference", label: "Reference", type: "text" },
      { key: "provider", label: "Provider", type: "text" },
      { key: "patient", label: "Patient", type: "text" },
      { key: "chart_no", label: "Chart #", type: "text" },
      { key: "guarantor", label: "Guarantor", type: "text" },
      { key: "entered_by", label: "Entered by", type: "text" },
      { key: "is_reversal", label: "Is a reversal", type: "bool" },
      ROWS,
    ],
  },
  payments: {
    key: "payments",
    label: "Payments received",
    description: "Each payment as received (before it is split across family members), with its deposit.",
    permission: "ledger.view",
    defaultColumns: ["received_on", "payer", "source", "method", "reference", "amount"],
    fields: [
      { key: "received_on", label: "Received on", type: "date" },
      month("month", "Received"),
      { key: "source", label: "From", type: "enum", options: opts(["patient", "Patient"], ["insurance", "Insurance"]) },
      { key: "payer", label: "Payer", type: "text" },
      { key: "guarantor", label: "Account (guarantor)", type: "text" },
      { key: "carrier", label: "Carrier", type: "text" },
      { key: "method", label: "Method", type: "text" },
      { key: "reference", label: "Reference", type: "text" },
      { key: "amount", label: "Amount", type: "money" },
      { key: "deposited_on", label: "Deposited on", type: "date" },
      { key: "voided", label: "Voided", type: "bool" },
      { key: "void_reason", label: "Void reason", type: "text" },
      { key: "entered_by", label: "Entered by", type: "text" },
      ROWS,
    ],
  },
  claims: {
    key: "claims",
    label: "Insurance claims",
    description: "Claims and predeterminations with what was billed, expected and paid.",
    permission: "ledger.view",
    defaultColumns: ["created_on", "patient", "carrier", "status", "billed", "paid", "age_days"],
    fields: [
      { key: "created_on", label: "Created on", type: "date" },
      month("month", "Created"),
      { key: "sent_on", label: "Sent on", type: "date" },
      { key: "status", label: "Status", type: "enum", options: opts(["draft", "Draft"], ["sent", "Sent"], ["accepted", "Accepted"], ["paid", "Paid"], ["denied", "Denied"], ["received", "Received (predetermination)"], ["replaced", "Replaced by a corrected claim"], ["void", "Void"]) },
      { key: "kind", label: "Kind", type: "enum", options: opts(["claim", "Claim"], ["predetermination", "Predetermination"]) },
      { key: "ordinal", label: "Primary / secondary", type: "enum", options: opts(["1", "Primary"], ["2", "Secondary"]) },
      { key: "carrier", label: "Carrier", type: "text" },
      { key: "employer", label: "Employer / group", type: "text" },
      { key: "patient", label: "Patient", type: "text" },
      { key: "chart_no", label: "Chart #", type: "text" },
      { key: "provider", label: "Provider", type: "text" },
      { key: "billed", label: "Billed", type: "money" },
      { key: "expected", label: "Expected", type: "money" },
      { key: "paid", label: "Paid", type: "money" },
      { key: "writeoff", label: "Write-off", type: "money" },
      { key: "paid_on", label: "Paid on", type: "date" },
      { key: "age_days", label: "Days since sent", type: "number" },
      { key: "payer_claim_number", label: "Payer claim #", type: "text" },
      ROWS,
    ],
  },
  recalls: {
    key: "recalls",
    label: "Recalls",
    description: "Patients on continuing care (cleanings, perio maintenance, x-rays) and when they're due.",
    permission: "schedule.view",
    defaultColumns: ["patient", "phone", "recall_type", "due", "last_done", "booked_for"],
    fields: [
      { key: "patient", label: "Patient", type: "text" },
      { key: "chart_no", label: "Chart #", type: "text" },
      { key: "phone", label: "Phone", type: "text" },
      { key: "email", label: "Email", type: "text" },
      { key: "recall_type", label: "Recall type", type: "text" },
      { key: "interval", label: "Every (months)", type: "number" },
      { key: "due", label: "Due", type: "date" },
      month("due_month", "Due"),
      { key: "days_overdue", label: "Days overdue", type: "number" },
      { key: "last_done", label: "Last done", type: "date" },
      { key: "booked_for", label: "Booked for", type: "date" },
      { key: "active", label: "Recall active", type: "bool" },
      { key: "patient_status", label: "Patient status", type: "enum", options: PATIENT_STATUS },
      { key: "provider", label: "Primary provider", type: "text" },
      ROWS,
    ],
  },
};

export const fieldOf = (source: SourceKey, key: string) => SOURCES[source].fields.find((f) => f.key === key);

// ---------------------------------------------------------------- filters

export const OPS = {
  eq: "is",
  neq: "is not",
  contains: "contains",
  starts: "starts with",
  in: "is any of",
  gt: "more than",
  gte: "at least",
  lt: "less than",
  lte: "at most",
  between: "between",
  before: "before",
  after: "after",
  range: "in",
  older_than: "more than … days ago",
  within_last: "in the last … days",
  within_next: "in the next … days",
  empty: "is empty",
  not_empty: "is not empty",
  yes: "is yes",
  no: "is no",
} as const;
export type Op = keyof typeof OPS;

export const OPS_FOR: Record<FieldType, Op[]> = {
  text: ["contains", "eq", "neq", "starts", "empty", "not_empty"],
  enum: ["in", "eq", "neq", "empty", "not_empty"],
  number: ["eq", "neq", "gt", "gte", "lt", "lte", "between", "empty", "not_empty"],
  money: ["gt", "gte", "lt", "lte", "eq", "neq", "between", "empty", "not_empty"],
  date: ["range", "between", "eq", "before", "after", "within_last", "within_next", "older_than", "empty", "not_empty"],
  time: ["gte", "lt", "eq"],
  bool: ["yes", "no"],
};

/** Ops that take no value. */
export const NO_VALUE: Op[] = ["empty", "not_empty", "yes", "no"];

export const DATE_PRESETS = {
  today: "today",
  yesterday: "yesterday",
  this_week: "this week",
  last_week: "last week",
  this_month: "this month",
  last_month: "last month",
  this_quarter: "this quarter",
  last_quarter: "last quarter",
  this_year: "this year",
  last_year: "last year",
  next_week: "next week",
  next_month: "next month",
} as const;
export type DatePreset = keyof typeof DATE_PRESETS;

const monthStart = (iso: string) => `${iso.slice(0, 8)}01`;
const shiftMonths = (iso: string, n: number) => {
  const [y, m] = iso.split("-").map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}-01`;
};

/** A relative range as [from, to] (inclusive) on `today`. Weeks start Monday. */
export function resolvePreset(p: DatePreset, today: string): [string, string] {
  const dow = (new Date(today + "T12:00:00Z").getUTCDay() + 6) % 7; // Monday = 0
  const mon = addDays(today, -dow);
  const m0 = monthStart(today);
  const q0 = shiftMonths(m0, -((Number(today.slice(5, 7)) - 1) % 3));
  const y = today.slice(0, 4);
  switch (p) {
    case "today": return [today, today];
    case "yesterday": return [addDays(today, -1), addDays(today, -1)];
    case "this_week": return [mon, addDays(mon, 6)];
    case "last_week": return [addDays(mon, -7), addDays(mon, -1)];
    case "next_week": return [addDays(mon, 7), addDays(mon, 13)];
    case "this_month": return [m0, addDays(shiftMonths(m0, 1), -1)];
    case "last_month": return [shiftMonths(m0, -1), addDays(m0, -1)];
    case "next_month": return [shiftMonths(m0, 1), addDays(shiftMonths(m0, 2), -1)];
    case "this_quarter": return [q0, addDays(shiftMonths(q0, 3), -1)];
    case "last_quarter": return [shiftMonths(q0, -3), addDays(q0, -1)];
    case "this_year": return [`${y}-01-01`, `${y}-12-31`];
    case "last_year": return [`${Number(y) - 1}-01-01`, `${Number(y) - 1}-12-31`];
  }
}

// ---------------------------------------------------------------- the spec

export const AGGS = { sum: "Total", count: "Count", avg: "Average", min: "Lowest / earliest", max: "Highest / latest" } as const;
export type Agg = keyof typeof AGGS;
/** Which summaries make sense for a type. */
export const AGGS_FOR: Record<FieldType, Agg[]> = {
  money: ["sum", "avg", "min", "max", "count"],
  number: ["sum", "avg", "min", "max", "count"],
  date: ["min", "max", "count"],
  time: ["min", "max", "count"],
  text: ["count"],
  enum: ["count"],
  bool: ["count"],
};

const column = z.object({ field: z.string().max(40), agg: z.enum(["sum", "count", "avg", "min", "max"]).nullish() });
const filter = z.object({
  field: z.string().max(40),
  op: z.enum(Object.keys(OPS) as [Op, ...Op[]]),
  value: z.union([z.string().max(200), z.array(z.string().max(200)).max(50)]).nullish(),
  value2: z.string().max(200).nullish(),
});
export const specSchema = z.object({
  source: z.enum(SOURCE_KEYS),
  columns: z.array(column).min(1).max(40),
  filters: z.array(filter).max(20).default([]),
  sort: z.array(z.object({ field: z.string().max(40), dir: z.enum(["asc", "desc"]) })).max(3).default([]),
});
export type ReportSpec = z.infer<typeof specSchema>;
export type SpecColumn = ReportSpec["columns"][number];
export type SpecFilter = ReportSpec["filters"][number];

const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const isNum = (s: string) => s.trim() !== "" && Number.isFinite(Number(s.replace(/[$,]/g, "")));
export const num = (s: string) => Number(s.replace(/[$,]/g, ""));

/** Check a spec against its source: known fields, summaries and operators that fit the type, values that parse. */
export function checkSpec(input: unknown): { ok: true; spec: ReportSpec } | { ok: false; error: string } {
  const parsed = specSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "That report isn't set up correctly." };
  const spec = parsed.data;
  const src = SOURCES[spec.source];
  for (const c of spec.columns) {
    const f = fieldOf(spec.source, c.field);
    if (!f) return { ok: false, error: `Unknown column "${c.field}".` };
    if (c.agg && !AGGS_FOR[f.type].includes(c.agg)) return { ok: false, error: `${f.label} can't be summarized as ${AGGS[c.agg].toLowerCase()}.` };
    if (c.field === "_rows" && c.agg && c.agg !== "sum") return { ok: false, error: "Number of rows is already a count." };
  }
  for (const fl of spec.filters) {
    const f = fieldOf(spec.source, fl.field);
    if (!f || fl.field === "_rows") return { ok: false, error: `Unknown filter field "${fl.field}".` };
    if (!OPS_FOR[f.type].includes(fl.op)) return { ok: false, error: `"${OPS[fl.op]}" doesn't work for ${f.label}.` };
    if (NO_VALUE.includes(fl.op)) continue;
    const v = fl.value;
    const one = Array.isArray(v) ? v[0] : v;
    if (fl.op === "in") {
      const list = Array.isArray(v) ? v : v ? [v] : [];
      if (!list.length) return { ok: false, error: `Pick at least one value for ${f.label}.` };
      if (f.options && list.some((x) => !f.options!.some((o) => o.value === x))) return { ok: false, error: `Unknown value for ${f.label}.` };
      continue;
    }
    if (one == null || one === "") return { ok: false, error: `Enter a value for ${f.label}.` };
    if (fl.op === "range") {
      if (!(one in DATE_PRESETS)) return { ok: false, error: `Pick a period for ${f.label}.` };
    } else if (fl.op === "older_than" || fl.op === "within_last" || fl.op === "within_next") {
      if (!/^\d{1,5}$/.test(one)) return { ok: false, error: `Enter a number of days for ${f.label}.` };
    } else if (f.type === "date") {
      if (!isDate(one) || (fl.op === "between" && !(fl.value2 && isDate(fl.value2)))) return { ok: false, error: `Enter a date for ${f.label}.` };
    } else if (f.type === "number" || f.type === "money" || f.type === "time") {
      if (!isNum(one) || (fl.op === "between" && !(fl.value2 && isNum(fl.value2)))) return { ok: false, error: `Enter a number for ${f.label}.` };
    } else if (f.type === "enum" && f.options && !f.options.some((o) => o.value === one)) {
      return { ok: false, error: `Unknown value for ${f.label}.` };
    }
  }
  for (const s of spec.sort) if (!spec.columns.some((c) => c.field === s.field)) return { ok: false, error: "Sort by a column that's in the report." };
  void src;
  return { ok: true, spec };
}

/** A report is a summary when any column is summarized (or counts rows): the other columns become the grouping. */
export const isSummary = (spec: Pick<ReportSpec, "columns">) => spec.columns.some((c) => c.agg || c.field === "_rows");

/** The type a column's values come out as (counts are numbers; min/max keep the field's type). */
export function columnType(f: FieldDef, agg: Agg | null | undefined): FieldType {
  if (f.key === "_rows" || agg === "count") return "number";
  if (agg === "avg" && f.type === "number") return "number";
  return f.type;
}

export function columnLabel(f: FieldDef, agg: Agg | null | undefined) {
  if (f.key === "_rows") return "Count";
  if (!agg) return f.label;
  return agg === "count" ? `${f.label} (count)` : `${f.label} (${AGGS[agg].toLowerCase()})`;
}

/** How a filter reads, for the report's description and the CSV header. */
export function describeFilter(source: SourceKey, fl: SpecFilter, today: string): string {
  const f = fieldOf(source, fl.field);
  if (!f) return "";
  const optLabel = (v: string) => f.options?.find((o) => o.value === v)?.label ?? v;
  const v = Array.isArray(fl.value) ? fl.value : fl.value ? [fl.value] : [];
  switch (fl.op) {
    case "empty":
    case "not_empty":
    case "yes":
    case "no":
      return `${f.label} ${OPS[fl.op]}`;
    case "in":
      return `${f.label} is ${v.map(optLabel).join(" or ")}`;
    case "range": {
      const [a, b] = resolvePreset(v[0] as DatePreset, today);
      return `${f.label} ${DATE_PRESETS[v[0] as DatePreset]} (${formatDate(a)} – ${formatDate(b)})`;
    }
    case "older_than":
      return `${f.label} more than ${v[0]} days ago`;
    case "within_last":
      return `${f.label} in the last ${v[0]} days`;
    case "within_next":
      return `${f.label} in the next ${v[0]} days`;
    case "between":
      return `${f.label} between ${show(f, v[0])} and ${show(f, fl.value2 ?? "")}`;
    default:
      return `${f.label} ${OPS[fl.op]} ${f.type === "enum" ? optLabel(v[0]) : show(f, v[0])}`;
  }
}

const show = (f: FieldDef, v: string) => (f.type === "date" ? formatDate(v) : f.type === "money" ? money(Math.round(num(v) * 100)) : f.type === "time" ? minToLabel(Number(v)) : `"${v}"`);

// ---------------------------------------------------------------- values

export type Cell = string | number | boolean | null;

/** On screen. */
export function displayValue(type: FieldType, v: Cell, options?: Option[]): string {
  if (v == null || v === "") return "";
  switch (type) {
    case "money": return money(Number(v));
    case "date": return formatDate(String(v));
    case "time": return minToLabel(Number(v));
    case "bool": return v ? "Yes" : "No";
    case "enum": return options?.find((o) => o.value === String(v))?.label ?? String(v);
    case "number": return Number.isInteger(Number(v)) ? Number(v).toLocaleString("en-US") : Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 });
    default: return String(v);
  }
}

/** In a CSV: plain numbers (dollars with cents), ISO dates, 24-hour times, Yes/No. */
export function csvValue(type: FieldType, v: Cell, options?: Option[]): string | number {
  if (v == null || v === "") return "";
  switch (type) {
    case "money": return (Number(v) / 100).toFixed(2);
    case "number": return Number.isInteger(Number(v)) ? Number(v) : Number(Number(v).toFixed(2));
    case "time": return `${String(Math.floor(Number(v) / 60)).padStart(2, "0")}:${String(Number(v) % 60).padStart(2, "0")}`;
    case "bool": return v ? "Yes" : "No";
    case "enum": return options?.find((o) => o.value === String(v))?.label ?? String(v);
    default: return String(v);
  }
}

/**
 * RFC 4180 CSV with a UTF-8 byte order mark (so Excel reads accents right).
 * Text that a spreadsheet would run as a formula (=, +, -, @, tab, CR) is
 * prefixed with an apostrophe; numbers are written as numbers.
 */
export function toCsv(header: string[], rows: (string | number)[][]): string {
  const cell = (v: string | number) => {
    if (typeof v === "number") return String(v);
    let s = v;
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return "﻿" + [header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}

/** Cents as a plain dollar amount for a CSV cell (for the Export CSV buttons on built-in lists). */
export const dollars = (cents: number | null | undefined) => (cents == null ? "" : (cents / 100).toFixed(2));

/** "Production by code 2026-11-23.csv" without characters file systems object to. */
export function csvFilename(name: string, today: string) {
  const base = name.replace(/[^\w .()-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "report";
  return /\d{4}-\d{2}-\d{2}$/.test(base) ? `${base}.csv` : `${base} ${today}.csv`; // a name that ends in its range needn't say today too
}

// ---------------------------------------------------------------- starting points

export type Starter = { key: string; name: string; description: string; spec: ReportSpec };

const spec = (source: SourceKey, columns: (string | [string, Agg])[], filters: SpecFilter[] = [], sort: ReportSpec["sort"] = []): ReportSpec => ({
  source,
  columns: columns.map((c) => (Array.isArray(c) ? { field: c[0], agg: c[1] } : { field: c })),
  filters,
  sort,
});

/** Ready-made reports to run as they are or start from. Some depend on today (this month's birthdays). */
export function starters(today: string): Starter[] {
  const thisMonth = String(Number(today.slice(5, 7)));
  return [
    { key: "birthdays", name: "Birthdays this month", description: "Active patients with a birthday this month, for cards or a text.", spec: spec("patients", ["name", "birth_date", "age", "phone", "email", "text_ok"], [{ field: "birth_month", op: "in", value: [thisMonth] }, { field: "status", op: "in", value: ["active"] }], [{ field: "birth_date", dir: "asc" }]) },
    { key: "new-patients", name: "New patients this month", description: "Patients added this month and where they came from.", spec: spec("patients", ["name", "created_on", "referral_source", "provider", "carrier", "phone"], [{ field: "created_on", op: "range", value: "this_month" }], [{ field: "created_on", dir: "asc" }]) },
    { key: "lapsed", name: "Not seen in 18 months", description: "Active patients whose last visit was more than 18 months ago and nothing is booked.", spec: spec("patients", ["name", "last_visit", "phone", "email", "provider", "family_balance"], [{ field: "status", op: "in", value: ["active"] }, { field: "last_visit", op: "older_than", value: "548" }, { field: "next_appt", op: "empty" }], [{ field: "last_visit", dir: "asc" }]) },
    { key: "mailing", name: "Mailing list", description: "Active guarantors with an address, for a postcard mailing.", spec: spec("patients", ["name", "address1", "city", "state", "zip", "email"], [{ field: "status", op: "in", value: ["active"] }, { field: "is_guarantor", op: "yes" }, { field: "address1", op: "not_empty" }], [{ field: "zip", dir: "asc" }]) },
    { key: "carriers", name: "Patients by insurance carrier", description: "How many active patients each carrier covers.", spec: spec("patients", ["carrier", "_rows"], [{ field: "status", op: "in", value: ["active"] }], [{ field: "_rows", dir: "desc" }]) },
    { key: "production-code", name: "Production by procedure code", description: "Completed procedures last month, by code.", spec: spec("procedures", ["code", "description", "_rows", ["fee", "sum"]], [{ field: "status", op: "in", value: ["completed"] }, { field: "completed_on", op: "range", value: "last_month" }], [{ field: "fee", dir: "desc" }]) },
    { key: "production-month", name: "Production by provider and month", description: "Completed work this year, by provider and month.", spec: spec("procedures", ["completed_month", "provider", "_rows", ["fee", "sum"]], [{ field: "status", op: "in", value: ["completed"] }, { field: "completed_on", op: "range", value: "this_year" }], [{ field: "completed_month", dir: "asc" }]) },
    { key: "payments-method", name: "Payments by method", description: "Payments received this month by method, voided ones left out.", spec: spec("payments", ["source", "method", "_rows", ["amount", "sum"]], [{ field: "received_on", op: "range", value: "this_month" }, { field: "voided", op: "no" }], [{ field: "amount", dir: "desc" }]) },
    { key: "adjustments", name: "Adjustments", description: "Write-offs, discounts and other adjustments last month.", spec: spec("ledger", ["posted_on", "patient", "description", "provider", "entered_by", "amount"], [{ field: "kind", op: "in", value: ["adjustment"] }, { field: "posted_on", op: "range", value: "last_month" }], [{ field: "posted_on", dir: "asc" }]) },
    { key: "claims-open", name: "Claims waiting over 30 days", description: "Sent claims with no payment after 30 days, oldest first.", spec: spec("claims", ["sent_on", "patient", "carrier", "payer_claim_number", "billed", "expected", "age_days"], [{ field: "status", op: "in", value: ["sent", "accepted"] }, { field: "kind", op: "in", value: ["claim"] }, { field: "sent_on", op: "older_than", value: "30" }], [{ field: "age_days", dir: "desc" }]) },
    { key: "broken", name: "Broken and cancelled appointments", description: "Visits missed or cancelled in the last 30 days.", spec: spec("appointments", ["date", "start", "patient", "phone", "provider", "reason", "status"], [{ field: "status", op: "in", value: ["broken", "cancelled"] }, { field: "date", op: "within_last", value: "30" }], [{ field: "date", dir: "desc" }]) },
    { key: "recall-overdue", name: "Overdue recall, not booked", description: "Active patients past due for a recall with nothing booked for it.", spec: spec("recalls", ["patient", "phone", "recall_type", "due", "days_overdue", "last_done"], [{ field: "active", op: "yes" }, { field: "patient_status", op: "in", value: ["active"] }, { field: "days_overdue", op: "gt", value: "0" }, { field: "booked_for", op: "empty" }], [{ field: "days_overdue", dir: "desc" }]) },
  ];
}
