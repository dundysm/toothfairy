/*
 * Patient forms: field definitions, the standard forms, validation, and what
 * a completed form proposes to change in the chart. Pure.
 */

export const FIELD_TYPES = ["heading", "statement", "text", "textarea", "date", "phone", "email", "yesno", "choice", "multi"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

/** Patient-record fields a form answer can update (staff approve each change). */
export const MAPPABLE = {
  firstName: "First name",
  lastName: "Last name",
  preferredName: "Preferred name",
  birthDate: "Birth date",
  sex: "Sex",
  phone: "Phone",
  email: "Email",
  address1: "Street",
  city: "City",
  state: "State",
  zip: "ZIP",
  textOk: "OK to text",
  allergies: "Allergies",
} as const;
export type MappableField = keyof typeof MAPPABLE;

export type FormField = {
  id: string;
  type: FieldType;
  label: string;
  required?: boolean;
  help?: string;
  options?: string[]; // choice / multi
  details?: boolean; // yesno: ask "please explain" when yes
  alert?: string; // yesno: a "yes" adds this to the patient's medical alerts
  maps?: MappableField;
};

export type AnswerValue = string | string[];
export type FormAnswers = Record<string, AnswerValue>; // yesno details live under "<id>__details"

export const isInput = (f: FormField) => f.type !== "heading" && f.type !== "statement";

const asText = (v: AnswerValue | undefined) => (Array.isArray(v) ? v.join(", ") : (v ?? "")).trim();

// ---------------------------------------------------------------- validation

const PHONE = /^\D*(\d\D*){10,15}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Clean answers to what the form asks, and list problems by field id. */
export function validateAnswers(fields: FormField[], raw: FormAnswers, today: string): { answers: FormAnswers; errors: Record<string, string> } {
  const answers: FormAnswers = {};
  const errors: Record<string, string> = {};
  for (const f of fields.filter(isInput)) {
    const v = raw[f.id];
    if (f.type === "multi") {
      const list = (Array.isArray(v) ? v : []).filter((x) => typeof x === "string" && (f.options ?? []).includes(x));
      if (list.length) answers[f.id] = [...new Set(list)];
      else if (f.required) errors[f.id] = "Choose at least one";
      continue;
    }
    const s = typeof v === "string" ? v.trim().slice(0, f.type === "textarea" ? 4000 : 300) : "";
    if (!s) {
      if (f.required) errors[f.id] = f.type === "yesno" ? "Answer yes or no" : "Required";
      continue;
    }
    if (f.type === "yesno" && s !== "yes" && s !== "no") errors[f.id] = "Answer yes or no";
    else if (f.type === "choice" && !(f.options ?? []).includes(s)) errors[f.id] = "Choose one of the options";
    else if (f.type === "date" && (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(Date.parse(s)) || s > today || s < "1900-01-01")) errors[f.id] = "Enter a valid date";
    else if (f.type === "phone" && !PHONE.test(s)) errors[f.id] = "Enter a phone number with area code";
    else if (f.type === "email" && !EMAIL.test(s)) errors[f.id] = "Enter a valid email";
    else answers[f.id] = s;
    if (f.type === "yesno" && s === "yes" && f.details) {
      const d = typeof raw[`${f.id}__details`] === "string" ? (raw[`${f.id}__details`] as string).trim().slice(0, 1000) : "";
      if (d) answers[`${f.id}__details`] = d;
    }
  }
  return { answers, errors };
}

// ---------------------------------------------------------------- chart updates

const SEX: Record<string, "F" | "M" | "X" | "U"> = { Female: "F", Male: "M", "Non-binary": "X", "Prefer not to say": "U" };
const SEX_LABEL: Record<string, string> = { F: "Female", M: "Male", X: "Non-binary", U: "Prefer not to say" };

export type PatientSnapshot = Partial<Record<MappableField | "medicalAlerts", string | boolean | null>>;
export type ChartChange = { field: MappableField | "medicalAlerts"; label: string; from: string; to: string; value: string | boolean };

/** Medical alerts a form's "yes" answers imply, e.g. "Blood thinners (warfarin); Joint replacement — premedicate?". */
export function alertsFrom(fields: FormField[], answers: FormAnswers): string[] {
  return fields.filter((f) => f.type === "yesno" && f.alert && answers[f.id] === "yes").map((f) => {
    const d = answers[`${f.id}__details`];
    return d ? `${f.alert} (${asText(d)})` : f.alert!;
  });
}

/**
 * What this form would change on the patient's record. Only fields the form
 * maps, only where the answer differs. Medical alerts are proposed when the
 * form asks about any condition that raises one.
 */
export function chartChanges(fields: FormField[], answers: FormAnswers, patient: PatientSnapshot): ChartChange[] {
  const out: ChartChange[] = [];
  const allergyParts: string[] = [];
  for (const f of fields) {
    const m = f.maps;
    if (!m) continue;
    const a = answers[f.id];
    if (m === "allergies") {
      if (Array.isArray(a)) allergyParts.push(...a);
      else if (a && !/^(none|no|n\/a|nkda)$/i.test(a.trim())) allergyParts.push(a.trim());
      continue;
    }
    if (a == null || asText(a) === "") continue;
    let value: string | boolean = asText(a);
    let shown = value;
    if (m === "sex") value = SEX[asText(a)] ?? "U";
    if (m === "textOk") {
      value = a === "yes";
      shown = value ? "Yes" : "No";
    }
    if (m === "state") value = shown = asText(a).toUpperCase().slice(0, 2);
    const cur = patient[m];
    const curShown = m === "sex" ? (SEX_LABEL[String(cur ?? "U")] ?? "") : m === "textOk" ? (cur ? "Yes" : "No") : String(cur ?? "");
    if (m === "sex" ? cur !== value : m === "textOk" ? Boolean(cur) !== value : curShown.trim().toLowerCase() !== String(value).trim().toLowerCase()) {
      out.push({ field: m, label: MAPPABLE[m], from: curShown, to: m === "sex" ? SEX_LABEL[value as string] : String(shown), value });
    }
  }
  if (fields.some((f) => f.maps === "allergies")) {
    const to = [...new Set(allergyParts)].join(", ");
    const from = String(patient.allergies ?? "");
    if (to.toLowerCase() !== from.trim().toLowerCase() && (to || from)) out.push({ field: "allergies", label: "Allergies", from, to: to || "(none)", value: to });
  }
  if (fields.some((f) => f.alert)) {
    const to = alertsFrom(fields, answers).join("; ");
    const from = String(patient.medicalAlerts ?? "");
    if (to.toLowerCase() !== from.trim().toLowerCase() && (to || from)) out.push({ field: "medicalAlerts", label: "Medical alerts", from, to: to || "(none)", value: to });
  }
  return out;
}

/** Field ids whose answer changed since the previous submission of the same form. */
export function changedSince(fields: FormField[], prev: FormAnswers | null, cur: FormAnswers): Set<string> {
  const out = new Set<string>();
  if (!prev) return out;
  for (const f of fields.filter(isInput)) {
    const a = asText(prev[f.id]) + "|" + asText(prev[`${f.id}__details`]);
    const b = asText(cur[f.id]) + "|" + asText(cur[`${f.id}__details`]);
    if (a !== b) out.add(f.id);
  }
  return out;
}

/** Stable JSON for hashing: keys sorted at every level. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}

/** Prefill a form from the chart (mapped fields) and the patient's previous answers to the same form. */
export function prefill(fields: FormField[], patient: PatientSnapshot, previous: FormAnswers | null): FormAnswers {
  const out: FormAnswers = { ...(previous ?? {}) };
  for (const f of fields) {
    if (!f.maps || f.maps === "allergies") continue;
    const v = patient[f.maps];
    if (v == null || v === "") continue;
    if (f.maps === "sex") out[f.id] = SEX_LABEL[String(v)] && v !== "U" ? SEX_LABEL[String(v)] : (out[f.id] ?? "");
    else if (f.maps === "textOk") out[f.id] = v ? "yes" : (out[f.id] ?? "");
    else out[f.id] = String(v);
  }
  return out;
}

// ---------------------------------------------------------------- the standard forms

type TemplateSeed = { key: string; name: string; description: string; requiresSignature: boolean; newPatient: boolean; fields: FormField[] };

const yn = (id: string, label: string, extra: Partial<FormField> = {}): FormField => ({ id, type: "yesno", label, required: true, ...extra });

export const DEFAULT_FORMS: TemplateSeed[] = [
  {
    key: "registration",
    name: "Patient information",
    description: "Contact details, emergency contact and insurance.",
    requiresSignature: false,
    newPatient: true,
    fields: [
      { id: "h1", type: "heading", label: "About you" },
      { id: "first", type: "text", label: "First name", required: true, maps: "firstName" },
      { id: "last", type: "text", label: "Last name", required: true, maps: "lastName" },
      { id: "preferred", type: "text", label: "Name you go by (optional)", maps: "preferredName" },
      { id: "dob", type: "date", label: "Date of birth", required: true, maps: "birthDate" },
      { id: "sex", type: "choice", label: "Sex", options: ["Female", "Male", "Non-binary", "Prefer not to say"], maps: "sex" },
      { id: "phone", type: "phone", label: "Mobile phone", required: true, maps: "phone" },
      { id: "textok", type: "yesno", label: "May we text you about appointments?", maps: "textOk", help: "Message and data rates may apply. Reply STOP to opt out." },
      { id: "email", type: "email", label: "Email", maps: "email" },
      { id: "street", type: "text", label: "Street address", maps: "address1" },
      { id: "city", type: "text", label: "City", maps: "city" },
      { id: "state", type: "text", label: "State", maps: "state" },
      { id: "zip", type: "text", label: "ZIP", maps: "zip" },
      { id: "h2", type: "heading", label: "Emergency contact" },
      { id: "ec_name", type: "text", label: "Name" },
      { id: "ec_rel", type: "text", label: "Relationship" },
      { id: "ec_phone", type: "phone", label: "Phone" },
      { id: "h3", type: "heading", label: "Dental insurance" },
      { id: "has_ins", type: "yesno", label: "Do you have dental insurance?", required: true },
      { id: "ins_carrier", type: "text", label: "Insurance company" },
      { id: "ins_subscriber", type: "text", label: "Policy holder's name" },
      { id: "ins_sub_dob", type: "date", label: "Policy holder's date of birth" },
      { id: "ins_member", type: "text", label: "Member / subscriber ID" },
      { id: "ins_group", type: "text", label: "Group number" },
      { id: "ins_employer", type: "text", label: "Policy holder's employer" },
      { id: "referral", type: "choice", label: "How did you hear about us?", options: ["Friend or family", "Another dentist", "Insurance directory", "Google / online search", "Social media", "Drove by", "Other"] },
    ],
  },
  {
    key: "medical",
    name: "Medical history",
    description: "Health conditions, medications and allergies. Please update it every year.",
    requiresSignature: true,
    newPatient: true,
    fields: [
      { id: "physician", type: "text", label: "Your physician's name and phone (optional)" },
      yn("under_care", "Are you being treated by a physician for anything right now?", { details: true }),
      { id: "h1", type: "heading", label: "Do you have, or have you had…" },
      yn("heart", "A heart condition, heart murmur, artificial valve or pacemaker?", { details: true, alert: "Heart condition" }),
      yn("joint", "An artificial joint (hip, knee, shoulder)?", { details: true, alert: "Joint replacement — check premedication" }),
      yn("bp", "High blood pressure?", { alert: "Hypertension" }),
      yn("diabetes", "Diabetes?", { alert: "Diabetes" }),
      yn("bleeding", "A bleeding problem, or do you take blood thinners?", { details: true, alert: "Bleeding risk / blood thinners" }),
      yn("lungs", "Asthma or another lung condition?", { alert: "Asthma / lung condition" }),
      yn("seizures", "Seizures or epilepsy?", { alert: "Seizures" }),
      yn("infectious", "Hepatitis, HIV or tuberculosis?", { alert: "Infectious disease" }),
      yn("cancer", "Cancer, radiation or chemotherapy?", { details: true, alert: "Cancer / radiation / chemo" }),
      yn("bisphos", "Bone-strengthening medicine (Fosamax, Boniva, Prolia…)?", { alert: "Bisphosphonate / antiresorptive" }),
      yn("pregnant", "Are you pregnant or nursing?", { alert: "Pregnant / nursing" }),
      yn("premed", "Has a doctor told you to take antibiotics before dental work?", { alert: "Premedicate before treatment" }),
      yn("tobacco", "Do you use tobacco or vape?"),
      { id: "meds", type: "textarea", label: "Medications you take (including vitamins and supplements)", help: "Write “none” if you don't take any." },
      { id: "allergies", type: "multi", label: "Are you allergic to any of these?", options: ["Penicillin or other antibiotics", "Codeine or other pain medicine", "Local anesthetic (numbing)", "Latex", "Aspirin / ibuprofen", "Metals"], maps: "allergies" },
      { id: "allergies_other", type: "text", label: "Other allergies", maps: "allergies" },
      { id: "other", type: "textarea", label: "Anything else about your health we should know?" },
      { id: "attest", type: "statement", label: "I've answered these questions accurately to the best of my knowledge, and I'll tell the office if anything changes." },
    ],
  },
  {
    key: "dental",
    name: "Dental history",
    description: "Your teeth, your concerns and how you feel about visits.",
    requiresSignature: false,
    newPatient: true,
    fields: [
      { id: "reason", type: "textarea", label: "What brings you in?", required: true },
      { id: "last", type: "choice", label: "When was your last dental visit?", options: ["Within 6 months", "6–12 months ago", "1–3 years ago", "More than 3 years ago", "Never / don't remember"] },
      { id: "concerns", type: "multi", label: "Do you have any of these?", options: ["Tooth pain", "Sensitivity to hot or cold", "Bleeding gums", "Bad breath", "Grinding or clenching", "Jaw pain or clicking", "Loose teeth", "Unhappy with how my teeth look"] },
      { id: "anxiety", type: "choice", label: "How do you feel about dental visits?", options: ["Relaxed", "A little nervous", "Very anxious"] },
      { id: "goals", type: "textarea", label: "Anything else you'd like us to know?" },
    ],
  },
  {
    key: "hipaa",
    name: "Privacy notice",
    description: "Acknowledgment that you've received our Notice of Privacy Practices.",
    requiresSignature: true,
    newPatient: true,
    fields: [
      {
        id: "notice",
        type: "statement",
        label:
          "Our Notice of Privacy Practices explains how we may use and share your health information, and your rights, including seeing and getting a copy of your records. You can ask for a copy at the front desk at any time. (Practice: replace this text with a summary of your own notice.)",
      },
      { id: "contact_ok", type: "multi", label: "We may leave appointment messages by:", options: ["Voicemail", "Text message", "Email", "With a family member"] },
      { id: "ack", type: "statement", label: "By signing, I acknowledge that I received the Notice of Privacy Practices." },
    ],
  },
  {
    key: "consent",
    name: "Consent & financial policy",
    description: "Permission for exams and x-rays, and how payment works.",
    requiresSignature: true,
    newPatient: true,
    fields: [
      {
        id: "consent",
        type: "statement",
        label:
          "I consent to an examination, x-rays and cleaning as the dentist and hygienist find necessary. Any other treatment will be explained to me, with its cost, before it is done. (Practice: replace with your own consent wording.)",
      },
      {
        id: "financial",
        type: "statement",
        label:
          "Payment is due when services are provided. We file insurance claims as a courtesy; I'm responsible for any amount insurance doesn't pay. Please give 24 hours' notice to change an appointment. (Practice: replace with your own financial policy.)",
      },
    ],
  },
];
