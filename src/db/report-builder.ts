import { sql, type SQL } from "drizzle-orm";
import type { AnyDb } from "./recall-setup";
import {
  columnLabel,
  columnType,
  fieldOf,
  isSummary,
  num,
  resolvePreset,
  SOURCES,
  type Cell,
  type DatePreset,
  type FieldType,
  type ReportSpec,
  type SourceKey,
  type SpecFilter,
} from "../lib/report-builder";

/*
 * The SQL behind the report builder. Every field is a fixed expression here;
 * a spec only picks among them, and every value it carries is a bound
 * parameter. Every source is limited to the practice.
 */

type Env = { P: number; today: string; tz: string };
type Src = { from: (e: Env) => SQL; where: (e: Env) => SQL; fields: Record<string, (e: Env) => SQL> };

const name = (a: string) => sql.raw(`${a}.last_name || ', ' || ${a}.first_name`);
const provName = (a: string) => sql.raw(`${a}.first_name || ' ' || ${a}.last_name`);
const localDay = (col: string, e: Env) => sql`(${sql.raw(col)} at time zone ${e.tz})::date`;
const LIVE = sql.raw(`('scheduled', 'confirmed', 'arrived', 'seated')`);

const SQL_SOURCES: Record<SourceKey, Src> = {
  patients: {
    from: () => sql`patients p left join providers pp on pp.id = p.primary_provider_id left join patients g on g.id = p.guarantor_id`,
    where: (e) => sql`p.practice_id = ${e.P}`,
    fields: {
      chart_no: () => sql`p.chart_no`,
      name: () => name("p"),
      first_name: () => sql`p.first_name`,
      last_name: () => sql`p.last_name`,
      preferred_name: () => sql`p.preferred_name`,
      birth_date: () => sql`p.birth_date`,
      birth_month: () => sql`extract(month from p.birth_date)::int::text`,
      age: (e) => sql`extract(year from age(${e.today}::date, p.birth_date))::int`,
      sex: () => sql`p.sex`,
      status: () => sql`p.status::text`,
      phone: () => sql`p.phone`,
      email: () => sql`p.email`,
      address1: () => sql`p.address1`,
      city: () => sql`p.city`,
      state: () => sql`p.state`,
      zip: () => sql`p.zip`,
      text_ok: () => sql`p.text_ok`,
      email_ok: () => sql`p.email_ok`,
      contact_pref: () => sql`p.contact_pref`,
      provider: () => provName("pp"),
      guarantor: () => name("g"),
      is_guarantor: () => sql`(p.guarantor_id is null or p.guarantor_id = p.id)`,
      referral_source: () => sql`p.referral_source`,
      medical_alerts: () => sql`p.medical_alerts`,
      allergies: () => sql`p.allergies`,
      created_on: (e) => localDay("p.created_at", e),
      created_month: (e) => sql`to_char(p.created_at at time zone ${e.tz}, 'YYYY-MM')`,
      first_visit: () => sql`(select min(ce.completed_on) from chart_entries ce where ce.patient_id = p.id and ce.status = 'completed')`,
      last_visit: () =>
        sql`(select max(d) from (select max(ce.completed_on) d from chart_entries ce where ce.patient_id = p.id and ce.status = 'completed'
          union all select max(a.date) from appointments a where a.patient_id = p.id and a.status = 'complete') v)`,
      next_appt: (e) => sql`(select min(a.date) from appointments a where a.patient_id = p.id and a.date >= ${e.today}::date and a.status in ${LIVE})`,
      own_balance: () => sql`(select coalesce(sum(le.amount_cents), 0) from ledger_entries le where le.patient_id = p.id)`,
      family_balance: () => sql`(select coalesce(sum(le.amount_cents), 0) from ledger_entries le where le.guarantor_id = coalesce(p.guarantor_id, p.id))`,
      carrier: () =>
        sql`(select c.name from patient_insurance pi join insurance_plans ip on ip.id = pi.plan_id join carriers c on c.id = ip.carrier_id where pi.patient_id = p.id order by pi.ordinal limit 1)`,
      employer: () => sql`(select coalesce(ip.employer, ip.group_name) from patient_insurance pi join insurance_plans ip on ip.id = pi.plan_id where pi.patient_id = p.id order by pi.ordinal limit 1)`,
      has_insurance: () => sql`exists (select 1 from patient_insurance pi where pi.patient_id = p.id)`,
    },
  },
  appointments: {
    from: () =>
      sql`appointments a join patients p on p.id = a.patient_id join providers pv on pv.id = a.provider_id join operatories o on o.id = a.operatory_id left join recall_types rt on rt.id = a.recall_type_id`,
    where: (e) => sql`a.practice_id = ${e.P}`,
    fields: {
      date: () => sql`a.date`,
      month: () => sql`to_char(a.date, 'YYYY-MM')`,
      weekday: () => sql`extract(dow from a.date)::int::text`,
      start: () => sql`a.start_min`,
      duration: () => sql`a.duration_min`,
      status: () => sql`a.status::text`,
      reason: () => sql`a.reason`,
      provider: () => provName("pv"),
      provider_kind: () => sql`pv.kind::text`,
      operatory: () => sql`o.name`,
      patient: () => name("p"),
      chart_no: () => sql`p.chart_no`,
      phone: () => sql`p.phone`,
      booked_on: (e) => localDay("a.created_at", e),
      source: () => sql`a.source`,
      recall_type: () => sql`rt.name`,
      pending: () => sql`a.pending_approval`,
      asap: () => sql`a.asap`,
    },
  },
  procedures: {
    from: () =>
      sql`chart_entries ce join patients p on p.id = ce.patient_id join procedure_codes pc on pc.id = ce.procedure_code_id
        left join providers pv on pv.id = ce.provider_id left join treatment_plans tp on tp.id = ce.treatment_plan_id left join appointments a on a.id = ce.appointment_id`,
    where: (e) => sql`ce.practice_id = ${e.P}`,
    fields: {
      status: () => sql`ce.status::text`,
      completed_on: () => sql`ce.completed_on`,
      completed_month: () => sql`to_char(ce.completed_on, 'YYYY-MM')`,
      code: () => sql`pc.code`,
      description: () => sql`pc.description`,
      category: () => sql`pc.category::text`,
      tooth: () => sql`ce.tooth`,
      surfaces: () => sql`ce.surfaces`,
      provider: () => provName("pv"),
      provider_kind: () => sql`pv.kind::text`,
      fee: () => sql`ce.fee_cents`,
      ins_estimate: () => sql`ce.ins_estimate_cents`,
      patient: () => name("p"),
      chart_no: () => sql`p.chart_no`,
      plan_status: () => sql`tp.status`,
      scheduled_on: () => sql`(case when a.status in ${LIVE} then a.date end)`,
      entered_on: (e) => localDay("ce.created_at", e),
    },
  },
  ledger: {
    from: () =>
      sql`ledger_entries le join patients p on p.id = le.patient_id join patients g on g.id = le.guarantor_id left join providers pv on pv.id = le.provider_id left join users u on u.id = le.created_by`,
    where: (e) => sql`le.practice_id = ${e.P}`,
    fields: {
      posted_on: () => sql`le.posted_on`,
      month: () => sql`to_char(le.posted_on, 'YYYY-MM')`,
      kind: () => sql`le.kind::text`,
      amount: () => sql`le.amount_cents`,
      description: () => sql`le.description`,
      method: () => sql`le.method`,
      reference: () => sql`le.reference`,
      provider: () => provName("pv"),
      patient: () => name("p"),
      chart_no: () => sql`p.chart_no`,
      guarantor: () => name("g"),
      entered_by: () => sql`u.name`,
      is_reversal: () => sql`(le.reverses_id is not null)`,
    },
  },
  payments: {
    from: () =>
      sql`payments pay join patients g on g.id = pay.guarantor_id left join carriers c on c.id = pay.carrier_id left join deposits d on d.id = pay.deposit_id left join users u on u.id = pay.created_by`,
    where: (e) => sql`pay.practice_id = ${e.P}`,
    fields: {
      received_on: () => sql`pay.received_on`,
      month: () => sql`to_char(pay.received_on, 'YYYY-MM')`,
      source: () => sql`pay.source::text`,
      payer: () => sql`(case when pay.source = 'insurance' then coalesce(c.name, 'Insurance') else g.last_name || ', ' || g.first_name end)`,
      guarantor: () => name("g"),
      carrier: () => sql`c.name`,
      method: () => sql`pay.method`,
      reference: () => sql`pay.reference`,
      amount: () => sql`pay.amount_cents`,
      deposited_on: () => sql`d.deposited_on`,
      voided: () => sql`(pay.voided_at is not null)`,
      void_reason: () => sql`pay.void_reason`,
      entered_by: () => sql`u.name`,
    },
  },
  claims: {
    from: () =>
      sql`claims cl join patients p on p.id = cl.patient_id join carriers c on c.id = cl.carrier_id join insurance_plans ip on ip.id = cl.plan_id left join providers pv on pv.id = cl.provider_id`,
    where: (e) => sql`cl.practice_id = ${e.P}`,
    fields: {
      created_on: (e) => localDay("cl.created_at", e),
      month: (e) => sql`to_char(cl.created_at at time zone ${e.tz}, 'YYYY-MM')`,
      sent_on: (e) => localDay("cl.sent_at", e),
      status: () => sql`cl.status::text`,
      kind: () => sql`cl.kind::text`,
      ordinal: () => sql`cl.ordinal::text`,
      carrier: () => sql`c.name`,
      employer: () => sql`coalesce(ip.employer, ip.group_name)`,
      patient: () => name("p"),
      chart_no: () => sql`p.chart_no`,
      provider: () => provName("pv"),
      billed: () => sql`(select coalesce(sum(l.fee_cents), 0) from claim_lines l where l.claim_id = cl.id)`,
      expected: () => sql`(select coalesce(sum(l.expected_cents), 0) from claim_lines l where l.claim_id = cl.id)`,
      paid: () => sql`(select coalesce(sum(l.paid_cents), 0) from claim_lines l where l.claim_id = cl.id)`,
      writeoff: () => sql`(select coalesce(sum(l.writeoff_cents), 0) from claim_lines l where l.claim_id = cl.id)`,
      paid_on: () => sql`cl.paid_on`,
      age_days: (e) => sql`(case when cl.sent_at is not null then ${e.today}::date - (cl.sent_at at time zone ${e.tz})::date end)`,
      payer_claim_number: () => sql`cl.payer_claim_number`,
    },
  },
  recalls: {
    from: () =>
      sql`patient_recalls pr join recall_types rt on rt.id = pr.recall_type_id join patients p on p.id = pr.patient_id left join providers pp on pp.id = p.primary_provider_id
        left join lateral (select max(ce.completed_on) d from chart_entries ce join procedure_codes pc on pc.id = ce.procedure_code_id
          where ce.patient_id = pr.patient_id and ce.status = 'completed' and pc.code in (select jsonb_array_elements_text(rt.codes))) ld on true`,
    where: (e) => sql`pr.practice_id = ${e.P}`,
    fields: {
      patient: () => name("p"),
      chart_no: () => sql`p.chart_no`,
      phone: () => sql`p.phone`,
      email: () => sql`p.email`,
      recall_type: () => sql`rt.name`,
      interval: () => sql`rt.interval_months`,
      due: () => DUE,
      due_month: () => sql`to_char(${DUE}, 'YYYY-MM')`,
      days_overdue: (e) => sql`(${e.today}::date - ${DUE})`,
      last_done: () => sql`ld.d`,
      booked_for: (e) =>
        sql`(select min(a.date) from appointments a where a.patient_id = pr.patient_id and a.recall_type_id = pr.recall_type_id and a.status in ${LIVE} and a.date >= ${e.today}::date)`,
      active: () => sql`(pr.active and rt.active)`,
      patient_status: () => sql`p.status::text`,
      provider: () => provName("pp"),
    },
  },
};

// same rule as computeDue in src/lib/recall.ts (Postgres month arithmetic clamps to the month's end, as addMonths does)
const DUE = sql`(case when pr.due_override is not null and (ld.d is null or pr.override_set_on is null or ld.d <= pr.override_set_on) then pr.due_override
  when ld.d is not null then (ld.d + make_interval(months => rt.interval_months))::date else pr.assigned_on end)`;

/** Every field in the catalog has SQL and vice versa (checked by a test). */
export function catalogGaps() {
  const gaps: string[] = [];
  for (const k of Object.keys(SOURCES) as SourceKey[]) {
    const meta = SOURCES[k].fields.map((f) => f.key).filter((f) => f !== "_rows");
    const have = Object.keys(SQL_SOURCES[k].fields);
    for (const f of meta) if (!have.includes(f)) gaps.push(`${k}.${f} has no SQL`);
    for (const f of have) if (!meta.includes(f)) gaps.push(`${k}.${f} is not in the catalog`);
  }
  return gaps;
}

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

function filterSql(source: SourceKey, f: SpecFilter, env: Env): SQL {
  const def = fieldOf(source, f.field)!;
  const e = SQL_SOURCES[source].fields[f.field](env);
  const list = Array.isArray(f.value) ? f.value : f.value != null ? [f.value] : [];
  const v = list[0] ?? "";
  const val = (x: string): SQL | string | number => {
    if (def.type === "money") return Math.round(num(x) * 100);
    if (def.type === "number" || def.type === "time") return num(x);
    if (def.type === "date") return sql`${x}::date`;
    return x;
  };
  const isText = def.type === "text" || def.type === "enum";
  const today = sql`${env.today}::date`;
  switch (f.op) {
    case "contains":
      return sql`(${e})::text ilike ${"%" + likeEscape(v) + "%"}`;
    case "starts":
      return sql`(${e})::text ilike ${likeEscape(v) + "%"}`;
    case "eq":
      return isText ? (def.type === "text" ? sql`lower((${e})::text) = lower(${v})` : sql`(${e})::text = ${v}`) : sql`${e} = ${val(v)}`;
    case "neq":
      return isText ? sql`((${e}) is null or ${def.type === "text" ? sql`lower((${e})::text) <> lower(${v})` : sql`(${e})::text <> ${v}`})` : sql`(${e}) is distinct from ${val(v)}`;
    case "in":
      return sql`(${e})::text in (${sql.join(list.map((x) => sql`${x}`), sql`, `)})`;
    case "gt":
    case "after":
      return sql`${e} > ${val(v)}`;
    case "gte":
      return sql`${e} >= ${val(v)}`;
    case "lt":
    case "before":
      return sql`${e} < ${val(v)}`;
    case "lte":
      return sql`${e} <= ${val(v)}`;
    case "between": {
      const [a, b] = [val(v), val(f.value2 ?? "")];
      return sql`${e} between ${a} and ${b}`;
    }
    case "range": {
      const [a, b] = resolvePreset(v as DatePreset, env.today);
      return sql`${e} between ${a}::date and ${b}::date`;
    }
    case "older_than":
      return sql`${e} < ${today} - ${Number(v)}::int`;
    case "within_last":
      return sql`${e} between ${today} - ${Number(v)}::int and ${today}`;
    case "within_next":
      return sql`${e} between ${today} and ${today} + ${Number(v)}::int`;
    case "empty":
      return isText ? sql`((${e}) is null or (${e})::text = '')` : sql`(${e}) is null`;
    case "not_empty":
      return isText ? sql`((${e}) is not null and (${e})::text <> '')` : sql`(${e}) is not null`;
    case "yes":
      return sql`coalesce(${e}, false)`;
    case "no":
      return sql`not coalesce(${e}, false)`;
  }
}

export type ReportColumn = { key: string; field: string; agg: string | null; label: string; type: FieldType; options?: { value: string; label: string }[]; total: boolean };
export type ReportResult = { columns: ReportColumn[]; rows: Cell[][]; count: number; truncated: boolean; totals: (number | null)[]; summary: boolean };

/** Run a checked spec. `limit` rows come back; `count` and `totals` cover every row. */
export async function runReport(db: AnyDb, env: Env, spec: ReportSpec, limit: number): Promise<ReportResult> {
  const src = SQL_SOURCES[spec.source];
  const summary = isSummary(spec);
  const columns: ReportColumn[] = spec.columns.map((c, i) => {
    const f = fieldOf(spec.source, c.field)!;
    const agg = c.field === "_rows" ? "count" : (c.agg ?? null);
    const type = columnType(f, agg as never);
    // totals: plain money/number columns in a list; sums and counts in a summary
    const total = summary ? agg === "sum" || agg === "count" : !agg && (f.type === "money" || (f.type === "number" && c.field !== "_rows" && !/age|days|interval|duration/.test(c.field)));
    return { key: `c${i}`, field: c.field, agg, label: columnLabel(f, agg as never), type, options: agg ? undefined : f.options, total };
  });
  const selects = spec.columns.map((c, i) => {
    const col = columns[i];
    const alias = sql.raw(`c${i}`);
    if (c.field === "_rows") return sql`count(*)::int as ${alias}`;
    const e = src.fields[c.field](env);
    const f = fieldOf(spec.source, c.field)!;
    const asText = f.type === "date" || f.type === "enum";
    switch (col.agg) {
      case "count":
        return sql`count(${e})::int as ${alias}`;
      case "sum":
        return sql`coalesce(sum(${e}), 0)::float8 as ${alias}`;
      case "avg":
        return sql`avg(${e})::float8 as ${alias}`;
      case "min":
        return asText ? sql`min(${e})::text as ${alias}` : sql`min(${e}) as ${alias}`;
      case "max":
        return asText ? sql`max(${e})::text as ${alias}` : sql`max(${e}) as ${alias}`;
      default:
        return asText ? sql`(${e})::text as ${alias}` : sql`${e} as ${alias}`;
    }
  });
  const where = sql.join([src.where(env), ...spec.filters.map((f) => filterSql(spec.source, f, env))], sql` and `);
  const groupPositions = summary ? columns.map((c, i) => (c.agg ? null : i + 1)).filter((x): x is number => x != null) : [];
  const groupBy = groupPositions.length ? sql` group by ${sql.raw(groupPositions.join(", "))}` : sql``;
  const sorts = spec.sort.length
    ? spec.sort.map((s) => `${spec.columns.findIndex((c) => c.field === s.field) + 1} ${s.dir} nulls last`)
    : summary
      ? groupPositions.map((p) => `${p} asc nulls last`)
      : ["1 asc nulls last"];
  const orderBy = sorts.length ? sql` order by ${sql.raw(sorts.join(", "))}` : sql``;
  const main = sql`select ${sql.join(selects, sql`, `)} from ${src.from(env)} where ${where}${groupBy}${orderBy}`;

  const rowsRes = await db.execute(sql`${main} limit ${limit + 1}`);
  const raw = rowsRes.rows as Record<string, unknown>[];
  const rows = raw.slice(0, limit).map((r) => columns.map((c) => normalize(r[c.key])));
  const totalCols = columns.filter((c) => c.total);
  const totalsRes = await db.execute(
    sql`with r as (${main}) select count(*)::int as n${totalCols.length ? sql`, ${sql.join(totalCols.map((c) => sql`coalesce(sum(${sql.raw(c.key)}), 0)::float8 as ${sql.raw(c.key)}`), sql`, `)}` : sql``} from r`,
  );
  const t = (totalsRes.rows as Record<string, unknown>[])[0] ?? {};
  return {
    columns,
    rows,
    count: Number(t.n ?? 0),
    truncated: raw.length > limit,
    totals: columns.map((c) => (c.total ? Number(t[c.key] ?? 0) : null)),
    summary,
  };
}

function normalize(v: unknown): Cell {
  if (v == null) return null;
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
  if (typeof v === "bigint") return Number(v);
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v);
}
