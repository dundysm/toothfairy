/*
 * Prescriptions: the checks run before a dentist signs one, the DEA number
 * check digit, and the wording printed on the pad. Pure.
 *
 * The drug checks are a short list of the ones that come up in dentistry
 * (allergy classes, blood thinners with NSAIDs, codeine in children…). They
 * are a safety net, not a drug-interaction database.
 */

export type Schedule = "II" | "III" | "IV" | "V";

// ---------------------------------------------------------------- DEA number

const REGISTRANT = "ABCDEFGHJKLMPRSTUX";

/**
 * A DEA registration number: two letters and seven digits, the last a check
 * digit. With a last name, the second letter must be its initial (or 9).
 */
export function deaValid(dea: string, lastName?: string): boolean {
  const d = dea.trim().toUpperCase();
  const m = /^([A-Z])([A-Z9])(\d{7})$/.exec(d);
  if (!m || !REGISTRANT.includes(m[1])) return false;
  if (lastName && m[2] !== "9" && m[2] !== lastName.trim().toUpperCase()[0]) return false;
  const n = m[3].split("").map(Number);
  const check = (n[0] + n[2] + n[4] + 2 * (n[1] + n[3] + n[5])) % 10;
  return check === n[6];
}

// ---------------------------------------------------------------- drug classes

type DrugClass = "penicillin" | "cephalosporin" | "macrolide" | "clindamycin" | "tetracycline" | "metronidazole" | "sulfa" | "nsaid" | "acetaminophen" | "opioid" | "codeine_tramadol" | "chlorhexidine" | "benzodiazepine";

/** Words in a drug name (brand or generic) or an allergy note that put it in a class. */
const CLASS_WORDS: Record<DrugClass, string[]> = {
  penicillin: ["penicillin", "pcn", "amoxicillin", "amoxil", "augmentin", "ampicillin", "dicloxacillin"],
  cephalosporin: ["cephalexin", "keflex", "cefadroxil", "cefuroxime", "cephalosporin", "cef"],
  macrolide: ["azithromycin", "zithromax", "z-pak", "zpak", "erythromycin", "clarithromycin", "biaxin", "macrolide"],
  clindamycin: ["clindamycin", "cleocin"],
  tetracycline: ["doxycycline", "tetracycline", "minocycline", "periostat"],
  metronidazole: ["metronidazole", "flagyl"],
  sulfa: ["sulfa", "sulfamethoxazole", "bactrim", "septra", "sulfonamide"],
  nsaid: ["ibuprofen", "motrin", "advil", "naproxen", "aleve", "anaprox", "aspirin", "asa", "nsaid", "ketorolac", "toradol", "meloxicam", "diclofenac", "celecoxib"],
  acetaminophen: ["acetaminophen", "apap", "tylenol", "paracetamol"],
  opioid: ["codeine", "hydrocodone", "oxycodone", "tramadol", "morphine", "opioid", "opiate", "vicodin", "norco", "percocet", "tylenol #3", "tylenol 3"],
  codeine_tramadol: ["codeine", "tramadol", "tylenol #3", "tylenol 3"],
  chlorhexidine: ["chlorhexidine", "peridex", "periogard"],
  benzodiazepine: ["diazepam", "valium", "triazolam", "halcion", "lorazepam", "ativan", "alprazolam", "xanax", "benzodiazepine"],
};

const has = (text: string, word: string) => new RegExp(`(^|[^a-z])${word.replace(/[.*+?^${}()|[\]\\#-]/g, "\\$&")}`, "i").test(text);

/** Classes a drug (or an allergy note) mentions. */
export function classesIn(text: string | null | undefined): Set<DrugClass> {
  const out = new Set<DrugClass>();
  if (!text) return out;
  for (const [cls, words] of Object.entries(CLASS_WORDS) as [DrugClass, string[]][]) if (words.some((w) => has(text, w))) out.add(cls);
  return out;
}

const ANTICOAGULANT = ["warfarin", "coumadin", "blood thinner", "apixaban", "eliquis", "rivaroxaban", "xarelto", "dabigatran", "pradaxa", "clopidogrel", "plavix", "heparin", "anticoag"];
const PREGNANT = ["pregnan"];

// ---------------------------------------------------------------- checks

export type RxIssue = { level: "block" | "warn"; text: string };

export type RxDraft = { drug: string; strength?: string | null; quantity: number; refills: number; schedule: Schedule | null };
export type RxPatient = { allergies: string | null; medicalAlerts: string | null; age: number | null };
export type RxPrescriber = { kind: string; name: string; dea: string | null; lastName: string };
export type RxRecent = { drug: string; writtenOn: string; voided: boolean };

const MAX_REFILLS: Record<Schedule, number> = { II: 0, III: 5, IV: 5, V: 5 };

/**
 * What stands in the way of this prescription (block) and what the prescriber
 * should look at before signing (warn).
 */
export function checkRx(rx: RxDraft, patient: RxPatient, prescriber: RxPrescriber, recent: RxRecent[], today: string): RxIssue[] {
  const out: RxIssue[] = [];
  const name = `${rx.drug}${rx.strength ? ` ${rx.strength}` : ""}`;

  // who may write it, and how
  if (prescriber.kind !== "dentist") out.push({ level: "block", text: `${prescriber.name} isn't a dentist; only dentists can be the prescriber` });
  if (!Number.isInteger(rx.quantity) || rx.quantity < 1) out.push({ level: "block", text: "Give a quantity to dispense" });
  if (rx.refills < 0 || !Number.isInteger(rx.refills)) out.push({ level: "block", text: "Refills must be a whole number" });
  if (rx.schedule) {
    if (!prescriber.dea) out.push({ level: "block", text: `${name} is a Schedule ${rx.schedule} controlled substance; ${prescriber.name} has no DEA number on file (Practice → Providers)` });
    else if (!deaValid(prescriber.dea, prescriber.lastName)) out.push({ level: "block", text: `${prescriber.name}'s DEA number doesn't check out; fix it under Practice → Providers` });
    if (rx.refills > MAX_REFILLS[rx.schedule]) out.push({ level: "block", text: rx.schedule === "II" ? "Schedule II prescriptions can't have refills" : `Schedule ${rx.schedule} allows at most ${MAX_REFILLS[rx.schedule]} refills` });
  }

  // allergies
  const drug = classesIn(rx.drug);
  const allergic = classesIn(patient.allergies);
  for (const cls of drug) {
    if (allergic.has(cls)) out.push({ level: "warn", text: `Allergy: patient lists "${patient.allergies}", and ${rx.drug} is in the same group` });
  }
  if (drug.has("cephalosporin") && allergic.has("penicillin") && !allergic.has("cephalosporin")) out.push({ level: "warn", text: `Penicillin allergy listed; ${rx.drug} (a cephalosporin) can cross-react` });

  // conditions
  const alerts = `${patient.medicalAlerts ?? ""} ${patient.allergies ?? ""}`.toLowerCase();
  const onThinner = ANTICOAGULANT.some((w) => alerts.includes(w));
  if (onThinner && drug.has("nsaid")) out.push({ level: "warn", text: `Medical alert "${patient.medicalAlerts}": NSAIDs and aspirin raise bleeding risk with blood thinners` });
  if (onThinner && drug.has("metronidazole")) out.push({ level: "warn", text: `Medical alert "${patient.medicalAlerts}": metronidazole strengthens warfarin` });
  const pregnant = PREGNANT.some((w) => alerts.includes(w));
  if (pregnant && (drug.has("nsaid") || drug.has("tetracycline"))) out.push({ level: "warn", text: `Medical alert "${patient.medicalAlerts}": ${drug.has("nsaid") ? "NSAIDs" : "tetracyclines"} are usually avoided in pregnancy` });
  if (pregnant && rx.schedule) out.push({ level: "warn", text: `Medical alert "${patient.medicalAlerts}": controlled substance in pregnancy` });

  // age
  if (patient.age != null && patient.age < 12 && drug.has("codeine_tramadol")) out.push({ level: "warn", text: `Patient is ${patient.age}: codeine and tramadol are contraindicated under 12 (FDA)` });
  if (patient.age != null && patient.age < 18 && rx.schedule === "II") out.push({ level: "warn", text: `Patient is ${patient.age}: Schedule II opioid for a minor` });
  if (patient.age != null && patient.age < 8 && drug.has("tetracycline")) out.push({ level: "warn", text: `Patient is ${patient.age}: tetracyclines stain developing teeth` });

  // the same drug again within two weeks
  const key = rx.drug.trim().toLowerCase().split(/[\s/]+/)[0];
  const again = recent.filter((r) => !r.voided && r.drug.trim().toLowerCase().split(/[\s/]+/)[0] === key && daysApart(r.writtenOn, today) <= 14);
  if (again.length) out.push({ level: "warn", text: `${rx.drug} was already prescribed on ${again.map((r) => r.writtenOn).join(", ")}` });

  return dedupe(out);
}

function daysApart(a: string, b: string) {
  return Math.abs((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 86_400_000);
}

function dedupe(xs: RxIssue[]) {
  const seen = new Set<string>();
  return xs.filter((x) => (seen.has(x.text) ? false : (seen.add(x.text), true)));
}

// ---------------------------------------------------------------- printing

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

/** 1–999 in words, as written on controlled-substance prescriptions so the quantity can't be altered. */
export function quantityInWords(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 999) return String(n);
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : "");
  return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` ${quantityInWords(n % 100)}` : ""}`;
}

/** "Amoxicillin 500 mg capsule". */
export function rxTitle(r: { drug: string; strength?: string | null; form?: string | null }) {
  return [r.drug, r.strength, r.form].filter(Boolean).join(" ");
}

/** "#21 (twenty-one)" for controlled substances, "#21" otherwise. */
export function dispenseLabel(r: { quantity: number; schedule: Schedule | null }) {
  return r.schedule ? `#${r.quantity} (${quantityInWords(r.quantity)})` : `#${r.quantity}`;
}

export const RX_CATEGORIES = ["Antibiotic", "Premedication", "Pain", "Anti-inflammatory", "Rinse", "Fluoride", "Antiviral", "Antifungal", "Sedation", "Other"];

/** The starting Rx list for a new practice: common dental prescriptions with usual adult directions. */
export const DEFAULT_RX: { category: string; drug: string; strength: string | null; form: string | null; quantity: number; sig: string; refills?: number; schedule?: Schedule; note?: string }[] = [
  { category: "Antibiotic", drug: "Amoxicillin", strength: "500 mg", form: "capsule", quantity: 21, sig: "Take 1 capsule by mouth 3 times a day for 7 days." },
  { category: "Antibiotic", drug: "Penicillin VK", strength: "500 mg", form: "tablet", quantity: 28, sig: "Take 1 tablet by mouth 4 times a day for 7 days." },
  { category: "Antibiotic", drug: "Clindamycin", strength: "300 mg", form: "capsule", quantity: 21, sig: "Take 1 capsule by mouth 3 times a day for 7 days. Take with a full glass of water." },
  { category: "Antibiotic", drug: "Azithromycin", strength: "250 mg", form: "tablet", quantity: 6, sig: "Take 2 tablets by mouth on day 1, then 1 tablet daily for 4 days." },
  { category: "Antibiotic", drug: "Metronidazole", strength: "500 mg", form: "tablet", quantity: 21, sig: "Take 1 tablet by mouth 3 times a day for 7 days. No alcohol during and for 3 days after." },
  { category: "Premedication", drug: "Amoxicillin", strength: "500 mg", form: "capsule", quantity: 4, sig: "Take 4 capsules (2 g) by mouth 30–60 minutes before the dental appointment." },
  { category: "Premedication", drug: "Azithromycin", strength: "500 mg", form: "tablet", quantity: 1, sig: "Take 1 tablet by mouth 30–60 minutes before the dental appointment." },
  { category: "Anti-inflammatory", drug: "Ibuprofen", strength: "600 mg", form: "tablet", quantity: 20, sig: "Take 1 tablet by mouth every 6 hours as needed for pain. Take with food." },
  { category: "Anti-inflammatory", drug: "Ibuprofen", strength: "800 mg", form: "tablet", quantity: 15, sig: "Take 1 tablet by mouth every 8 hours as needed for pain. Take with food." },
  { category: "Pain", drug: "Acetaminophen/Codeine", strength: "300 mg/30 mg", form: "tablet", quantity: 12, sig: "Take 1–2 tablets by mouth every 6 hours as needed for severe pain.", schedule: "III" },
  { category: "Pain", drug: "Hydrocodone/Acetaminophen", strength: "5 mg/325 mg", form: "tablet", quantity: 10, sig: "Take 1 tablet by mouth every 6 hours as needed for severe pain. Do not drive.", schedule: "II" },
  { category: "Rinse", drug: "Chlorhexidine gluconate", strength: "0.12%", form: "oral rinse", quantity: 1, sig: "Rinse with 15 mL for 30 seconds twice a day after brushing, then spit. Do not swallow.", note: "Dispense one 473 mL bottle", refills: 1 },
  { category: "Fluoride", drug: "Sodium fluoride", strength: "1.1%", form: "toothpaste", quantity: 1, sig: "Brush with a thin ribbon once a day at bedtime, spit, do not rinse.", note: "Dispense one 100 mL tube", refills: 3 },
  { category: "Antiviral", drug: "Valacyclovir", strength: "1 g", form: "tablet", quantity: 4, sig: "Take 2 tablets by mouth at the first sign of a cold sore, then 2 tablets 12 hours later." },
  { category: "Antifungal", drug: "Nystatin", strength: "100,000 units/mL", form: "oral suspension", quantity: 1, sig: "Swish 5 mL in the mouth for 2 minutes and swallow, 4 times a day for 7 days.", note: "Dispense 60 mL" },
  { category: "Sedation", drug: "Triazolam", strength: "0.25 mg", form: "tablet", quantity: 1, sig: "Take 1 tablet by mouth 1 hour before the appointment. Have someone drive you.", schedule: "IV" },
];
