/*
 * What each export file holds and which column headings mean what.
 *
 * Aliases cover headings commonly seen in Dentrix exports and conversion
 * vendors' files, plus plain English. They are a starting point: every file
 * gets a mapping screen, and a real practice's export should be checked
 * column by column before go-live.
 */

export type FieldDef = { key: string; label: string; required?: boolean; aliases: string[]; hint?: string };
export type EntityDef = { key: EntityKey; label: string; description: string; fields: FieldDef[] };

export const ENTITY_KEYS = ["providers", "patients", "insurance", "fees", "procedures", "appointments", "ledger", "balances", "recall", "notes"] as const;
export type EntityKey = (typeof ENTITY_KEYS)[number];

const f = (key: string, label: string, aliases: string[], opts: Partial<FieldDef> = {}): FieldDef => ({ key, label, aliases, ...opts });

export const ENTITIES: Record<EntityKey, EntityDef> = {
  providers: {
    key: "providers",
    label: "Providers",
    description: "Dentists and hygienists. Their old IDs (e.g. DDS1, HYG1) link patients, appointments and procedures.",
    fields: [
      f("id", "Provider ID", ["provider id", "prov id", "provid", "provider", "id", "rsc id", "provider code"], { required: true }),
      f("first", "First name", ["first name", "first", "fname"], { required: true }),
      f("last", "Last name", ["last name", "last", "lname"], { required: true }),
      f("type", "Type", ["type", "provider type", "specialty", "kind", "title"], { hint: "Dentist / Hygienist / Assistant (guessed from the ID if blank)" }),
      f("npi", "NPI", ["npi", "npi number", "national provider id"]),
    ],
  },
  patients: {
    key: "patients",
    label: "Patients",
    description: "Everyone on file, including non-patient guarantors. One row per person.",
    fields: [
      f("id", "Patient ID", ["patient id", "patid", "pat id", "patient number", "patient no", "id", "patnum"], { required: true }),
      f("chart", "Chart number", ["chart number", "chart #", "chart no", "chart", "chartnum", "chart num"], { hint: "Kept as-is so staff can find people by their old chart number" }),
      f("last", "Last name", ["last name", "last", "lname", "lastname"], { required: true }),
      f("first", "First name", ["first name", "first", "fname", "firstname"], { required: true }),
      f("preferred", "Preferred name", ["preferred name", "preferred", "nickname", "goes by"]),
      f("birthdate", "Birth date", ["birth date", "birthdate", "dob", "date of birth", "birthday"]),
      f("sex", "Sex", ["sex", "gender"]),
      f("cell", "Mobile phone", ["cell phone", "cell", "mobile", "mobile phone", "wireless phone", "wireless"]),
      f("home_phone", "Home phone", ["home phone", "phone", "home", "phone number"]),
      f("work_phone", "Work phone", ["work phone", "work", "business phone"]),
      f("email", "Email", ["email", "email address", "e-mail"]),
      f("address1", "Street", ["street", "address", "address 1", "address1", "street 1", "street1", "address line 1"]),
      f("address2", "Street 2", ["address 2", "address2", "street 2", "street2", "address line 2"]),
      f("city", "City", ["city"]),
      f("state", "State", ["state", "st"]),
      f("zip", "ZIP", ["zip", "zip code", "zipcode", "postal code"]),
      f("guarantor", "Guarantor ID", ["guarantor id", "guarid", "guar id", "guarantor", "responsible party id", "head of house"], { hint: "The patient ID of who pays the account. Blank = themself" }),
      f("provider", "Primary provider ID", ["prov1", "primary provider", "provider id", "provider", "prim prov"]),
      f("status", "Status", ["status", "patient status"], { hint: "Patient / Non-patient / Inactive / Archived / Deceased" }),
      f("medical_alert", "Medical alerts", ["medical alerts", "medical alert", "med alert", "medalert", "alerts"]),
      f("allergies", "Allergies", ["allergies", "allergy"]),
      f("notes", "Patient notes", ["notes", "note", "patient note", "patient notes"]),
      f("text_ok", "OK to text", ["ok to text", "text ok", "text consent", "sms consent", "textok"], { hint: "Y / N" }),
      f("balance", "Family balance", ["family balance", "account balance", "guarantor balance", "balance", "acct balance"], { hint: "On the guarantor's row; used to check the ledger after import" }),
    ],
  },
  insurance: {
    key: "insurance",
    label: "Insurance coverage",
    description: "One row per patient per coverage (primary, secondary), with the carrier and employer plan.",
    fields: [
      f("patient", "Patient ID", ["patient id", "patid", "pat id", "patient"], { required: true }),
      f("carrier", "Carrier name", ["carrier name", "carrier", "insurance company", "ins company", "insurance carrier"], { required: true }),
      f("payer_id", "Payer ID", ["payer id", "payor id", "electronic id", "eid", "payerid"]),
      f("group_number", "Group number", ["group number", "group #", "group no", "group num", "groupnum"]),
      f("group_name", "Plan / group name", ["group name", "plan name", "group plan name", "plan"]),
      f("employer", "Employer", ["employer", "employer name"]),
      f("ordinal", "Primary / secondary", ["coverage order", "ins order", "order", "rank", "primary secondary", "coverage", "ordinal"], { hint: "1 / 2 or Primary / Secondary (default primary)" }),
      f("subscriber", "Subscriber patient ID", ["subscriber patient id", "subscriber pat id", "subscriber", "insured patient id"]),
      f("member_id", "Member ID", ["member id", "subscriber id", "subscriber number", "insured id", "ins id", "id number", "member number", "subscriber #"]),
      f("relationship", "Relationship to subscriber", ["relationship", "relation to subscriber", "relation", "rel to sub"]),
      f("annual_max", "Annual maximum", ["annual max", "annual maximum", "max", "yearly max"]),
      f("deductible", "Deductible", ["deductible", "individual deductible", "ded"]),
      f("pct_preventive", "Preventive %", ["preventive %", "preventive", "prev %", "diagnostic preventive"]),
      f("pct_basic", "Basic %", ["basic %", "basic", "restorative %"]),
      f("pct_major", "Major %", ["major %", "major", "prosthodontics %"]),
    ],
  },
  fees: {
    key: "fees",
    label: "Procedure codes & fees",
    description: "Your fee schedule (UCR). Codes used in procedures that aren't listed are created from the procedure rows.",
    fields: [
      f("code", "Code", ["procedure code", "code", "ada code", "cdt code", "proc code"], { required: true }),
      f("description", "Description", ["description", "desc", "procedure", "name"]),
      f("fee", "Fee", ["fee", "ucr fee", "ucr", "amount", "price", "standard fee"], { required: true }),
      f("abbr", "Short name", ["abbr", "abbreviation", "short name", "abbrev"]),
    ],
  },
  procedures: {
    key: "procedures",
    label: "Procedures (chart)",
    description: "Completed, existing and treatment-planned work. Never posts charges — money comes from the ledger file.",
    fields: [
      f("patient", "Patient ID", ["patient id", "patid", "pat id", "patient"], { required: true }),
      f("date", "Date", ["procedure date", "proc date", "date", "service date", "date of service"], { required: true }),
      f("code", "Code", ["procedure code", "code", "ada code", "cdt code", "proc code"], { required: true }),
      f("status", "Status", ["status", "proc status", "procedure status", "type"], { required: true, hint: "C / Complete, TP / Treatment plan, E / EC / EO / Existing, Cond" }),
      f("tooth", "Tooth", ["tooth", "tooth #", "tooth number", "th"]),
      f("surfaces", "Surfaces", ["surfaces", "surface", "surf"]),
      f("area", "Quadrant / arch", ["quadrant", "quad", "arch", "area"]),
      f("provider", "Provider ID", ["provider id", "provider", "prov", "prov id"]),
      f("fee", "Fee", ["fee", "amount", "charge"]),
      f("description", "Description", ["description", "desc"]),
    ],
  },
  appointments: {
    key: "appointments",
    label: "Appointments",
    description: "Upcoming visits (and past ones if you want them on the patient's history).",
    fields: [
      f("patient", "Patient ID", ["patient id", "patid", "pat id", "patient"], { required: true }),
      f("date", "Date", ["appointment date", "appt date", "date"], { required: true }),
      f("time", "Start time", ["start time", "appt time", "time", "start"], { required: true }),
      f("length", "Length (minutes)", ["length", "minutes", "duration", "length (min)", "appt length"]),
      f("end_time", "End time", ["end time", "end"]),
      f("operatory", "Operatory", ["operatory", "op", "op id", "chair", "operatory id", "room"]),
      f("provider", "Provider ID", ["provider id", "provider", "prov", "prov id"]),
      f("status", "Status", ["status", "appt status", "appointment status"]),
      f("reason", "Reason", ["reason", "appt reason", "description", "procedures", "note"]),
    ],
  },
  ledger: {
    key: "ledger",
    label: "Ledger transactions (full history)",
    description: "Every charge, payment and adjustment. Use this or Balances, not both.",
    fields: [
      f("patient", "Patient ID", ["patient id", "patid", "pat id", "patient"], { required: true }),
      f("date", "Date", ["date", "trans date", "transaction date", "posted date", "entry date"], { required: true }),
      f("type", "Type", ["type", "transaction type", "trans type", "entry type"], { required: true, hint: "Procedure/charge, Payment, Insurance payment, Credit/charge adjustment, Refund" }),
      f("amount", "Amount", ["amount", "amt", "total"], { required: true }),
      f("description", "Description", ["description", "desc", "memo"]),
      f("method", "Payment method", ["payment type", "method", "payment method", "pay type"]),
      f("reference", "Check # / reference", ["check number", "check #", "check no", "reference", "ref"]),
      f("provider", "Provider ID", ["provider id", "provider", "prov"]),
    ],
  },
  balances: {
    key: "balances",
    label: "Balances (balance forward)",
    description: "One row per account with aging buckets. Simpler than full history; aging stays correct.",
    fields: [
      f("guarantor", "Guarantor / account ID", ["guarantor id", "guarid", "account", "account id", "patient id", "patid"], { required: true }),
      f("current", "0-30 days", ["0-30", "current", "0-30 days", "0 30"]),
      f("d31", "31-60 days", ["31-60", "31-60 days", "31 60"]),
      f("d61", "61-90 days", ["61-90", "61-90 days", "61 90"]),
      f("d91", "Over 90 days", ["over 90", "90+", "91+", ">90", "91-120", "over 90 days"]),
      f("total", "Total", ["total", "balance", "total balance"], { hint: "Used only to double-check the buckets" }),
    ],
  },
  recall: {
    key: "recall",
    label: "Recall (continuing care)",
    description: "Who is due for what. The due date holds until the patient's next qualifying visit here.",
    fields: [
      f("patient", "Patient ID", ["patient id", "patid", "pat id", "patient"], { required: true }),
      f("type", "Recall type", ["recall type", "continuing care type", "cc type", "type", "recall"], { required: true }),
      f("due", "Due date", ["due date", "due", "next due", "recall due"], { required: true }),
      f("interval", "Interval", ["interval", "recall interval", "months"], { hint: "e.g. 6M, 6 months, 3" }),
    ],
  },
  notes: {
    key: "notes",
    label: "Clinical notes",
    description: "Imported as signed, locked notes marked as coming from the old system.",
    fields: [
      f("patient", "Patient ID", ["patient id", "patid", "pat id", "patient"], { required: true }),
      f("date", "Date", ["date", "note date", "entry date"], { required: true }),
      f("text", "Note", ["note", "text", "note text", "clinical note", "notes"], { required: true }),
      f("author", "Author", ["author", "provider", "entered by", "provider id", "user"]),
    ],
  },
};

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9%#+>]/g, "");

/** Match each field to a column by heading. Exact alias matches win; a column is used once. */
export function autoMap(entity: EntityKey, headers: string[]): Record<string, number | null> {
  const def = ENTITIES[entity];
  const hn = headers.map(norm);
  const used = new Set<number>();
  const out: Record<string, number | null> = {};
  for (const field of def.fields) {
    let hit: number | null = null;
    for (const alias of [field.label, ...field.aliases]) {
      const i = hn.findIndex((h, idx) => !used.has(idx) && h === norm(alias));
      if (i >= 0) {
        hit = i;
        break;
      }
    }
    out[field.key] = hit;
    if (hit != null) used.add(hit);
  }
  return out;
}

export function missingRequired(entity: EntityKey, mapping: Record<string, number | null>): string[] {
  return ENTITIES[entity].fields.filter((x) => x.required && mapping[x.key] == null).map((x) => x.label);
}

/** A starter CSV (headings only) for each file. */
export function templateHeader(entity: EntityKey) {
  return ENTITIES[entity].fields.map((x) => x.label).join(",");
}
