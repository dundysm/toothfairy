/*
 * Turning old-system text into Toothfairy values. Pure; every function
 * returns null (blank / unknown) rather than guessing silently, and the
 * planner reports what it couldn't read.
 */

import { isValidTooth, normalizeSurfaces } from "../teeth";

const pad = (n: number) => String(n).padStart(2, "0");

function validYMD(y: number, m: number, d: number) {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  if (y < 1880) return null; // placeholder "no date" values
  return `${y}-${pad(m)}-${pad(d)}`;
}

/**
 * Dates as exports write them: 2024-03-05, 3/5/2024, 03-05-2024, 20240305,
 * 3/5/24 (two-digit years pivot on today), with or without a time after.
 * 1/1/1900-style placeholders read as blank.
 */
export function parseDate(raw: string, today: string): string | null | "invalid" {
  const s = raw.trim();
  if (!s) return null;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/.exec(s);
  if (m) return finish(validYMD(+m[1], +m[2], +m[3]));
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?:\s.*)?$/.exec(s);
  if (m) {
    let y = +m[3];
    if (m[3].length === 2) {
      const cur = Number(today.slice(2, 4));
      y += y > cur ? 1900 : 2000;
    }
    return finish(validYMD(y, +m[1], +m[2]));
  }
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (m) return finish(validYMD(+m[1], +m[2], +m[3]));
  return "invalid";
  function finish(v: string | null) {
    if (v === "1900-01-01" || v === "1899-12-30" || v === "1899-12-31") return null;
    return v ?? "invalid";
  }
}

/** "$1,234.56", "-12", "(12.00)", "12.00-" -> cents. Blank -> null. */
export function parseMoney(raw: string): number | null | "invalid" {
  let s = raw.trim();
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  if (s.endsWith("-")) {
    neg = true;
    s = s.slice(0, -1);
  }
  s = s.replace(/[$,\s]/g, "");
  if (s.startsWith("-")) {
    neg = !neg;
    s = s.slice(1);
  }
  if (!/^\d+(\.\d{1,4})?$|^\.\d{1,4}$/.test(s)) return "invalid";
  const cents = Math.round(Number(s) * 100);
  return neg ? -cents : cents;
}

/** "9:30 AM", "09:30", "0930", "13:30:00", "9:30a", "9am", "2024-03-05 09:30" -> minutes from midnight. */
export function parseTime(raw: string): number | null | "invalid" {
  let s = raw.trim().toLowerCase();
  if (!s) return null;
  const withDate = /\d{1,4}[-/]\d{1,2}[-/]\d{1,4}[ t](.+)$/.exec(s);
  if (withDate) s = withDate[1].trim();
  const m = /^(\d{1,2})(?::?(\d{2}))?(?::\d{2})?\s*([ap])?\.?m?\.?$/.exec(s);
  if (!m) return "invalid";
  let h = +m[1];
  const min = m[2] ? +m[2] : 0;
  if (m[3] === "p" && h < 12) h += 12;
  if (m[3] === "a" && h === 12) h = 0;
  if (h > 23 || min > 59) return "invalid";
  return h * 60 + min;
}

export function parseBool(raw: string): boolean | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (["y", "yes", "true", "1", "x", "t", "ok"].includes(s)) return true;
  if (["n", "no", "false", "0", "f"].includes(s)) return false;
  return null;
}

export function parseSex(raw: string): "M" | "F" | "X" | "U" {
  const s = raw.trim().toLowerCase();
  if (s === "m" || s === "male") return "M";
  if (s === "f" || s === "female") return "F";
  if (s === "x" || s.startsWith("non") || s === "other") return "X";
  return "U";
}

export function parsePatientStatus(raw: string): "active" | "inactive" | "archived" | "deceased" | null {
  const s = raw.trim().toLowerCase();
  if (!s || s === "patient" || s === "active" || s === "a") return "active";
  if (s.startsWith("non") || s === "inactive" || s === "i") return "inactive"; // non-patients are responsible parties only
  if (s.startsWith("archiv")) return "archived";
  if (s.startsWith("deceas") || s === "dead") return "deceased";
  return null;
}

export function providerKind(type: string, id: string): "dentist" | "hygienist" | "assistant" {
  const t = type.trim().toLowerCase();
  if (/hyg|rdh/.test(t)) return "hygienist";
  if (/assist|^r?da$/.test(t)) return "assistant";
  if (t) return "dentist";
  const i = id.trim().toUpperCase();
  if (/^(HYG|RDH|HY)/.test(i)) return "hygienist";
  if (/^(DA|ASST|RDA)/.test(i)) return "assistant";
  return "dentist";
}

/** Dentrix-style procedure status codes and plain words. "skip" = deliberately not imported (deleted). */
export function parseProcStatus(raw: string): { status: "completed" | "planned" | "existing" | "condition"; referred?: boolean } | "skip" | null {
  const s = raw.trim().toLowerCase().replace(/[^a-z ]/g, "");
  if (["c", "comp", "complete", "completed", "done"].includes(s)) return { status: "completed" };
  if (["tp", "tx", "plan", "planned", "treatment plan", "treatment planned", "treatmentplan"].includes(s)) return { status: "planned" };
  if (["e", "ec", "eo", "ex", "existing", "existing current", "existing other"].includes(s)) return { status: "existing" };
  if (["r", "ref", "referred", "referred out"].includes(s)) return { status: "existing", referred: true };
  if (["cond", "condition", "finding", "dx"].includes(s)) return { status: "condition" };
  if (["d", "del", "deleted", "void", "voided"].includes(s)) return "skip";
  return null;
}

/** "#3", "03", "3", "A" -> tooth; supernumerary or junk -> "invalid". */
export function parseTooth(raw: string): string | null | "invalid" {
  const s = raw.trim().toUpperCase().replace(/^#/, "");
  if (!s) return null;
  const t = /^\d+$/.test(s) ? String(Number(s)) : s;
  return isValidTooth(t) ? t : "invalid";
}

export function parseSurfaces(raw: string): string | null {
  const s = normalizeSurfaces(raw.replace(/\d/g, ""));
  return s || null;
}

export function parseArea(raw: string): "UR" | "UL" | "LL" | "LR" | "U" | "L" | null | "invalid" {
  const s = raw.trim().toUpperCase().replace(/[^A-Z]/g, "");
  if (!s) return null;
  if (["UR", "UL", "LL", "LR"].includes(s)) return s as "UR";
  if (s === "UPPERRIGHT") return "UR";
  if (s === "UPPERLEFT") return "UL";
  if (s === "LOWERLEFT") return "LL";
  if (s === "LOWERRIGHT") return "LR";
  if (["U", "UA", "UPPER", "MAX", "MAXILLARY", "UPPERARCH"].includes(s)) return "U";
  if (["L", "LA", "LOWER", "MAND", "MANDIBULAR", "LOWERARCH"].includes(s)) return "L";
  return "invalid";
}

export type ApptStatus = "scheduled" | "confirmed" | "arrived" | "seated" | "complete" | "broken" | "cancelled";

/** Free-text appointment status; blank past visits count as complete, blank future ones as scheduled. */
export function parseApptStatus(raw: string, date: string, today: string): ApptStatus | null {
  const s = raw.trim().toLowerCase();
  if (!s) return date < today ? "complete" : "scheduled";
  if (/broke|no.?show|missed|fta/.test(s)) return "broken";
  if (/cancel/.test(s)) return "cancelled";
  if (/complet|checked out|check.?out|done|posted/.test(s)) return "complete";
  if (/seat|in chair/.test(s)) return "seated";
  if (/arriv|here|checked in/.test(s)) return "arrived";
  if (/confirm/.test(s)) return "confirmed";
  if (/sched|book|unconfirm|pending|left message|lm/.test(s)) return date < today ? "complete" : "scheduled";
  return null;
}

export type LedgerKind = "charge" | "payment" | "insurance_payment" | "adjustment" | "refund";

/**
 * Transaction type + amount -> our kind and signed amount (charges +, money
 * in -). Exports usually show amounts positive and let the type carry the
 * sign; a negative payment is a reversal (bounced check) and becomes a refund.
 */
export function parseLedger(type: string, cents: number): { kind: LedgerKind; amountCents: number } | null {
  const t = type.trim().toLowerCase();
  const abs = Math.abs(cents);
  if (/refund/.test(t)) return { kind: "refund", amountCents: abs };
  if (/ins(urance)?\.?\s*(pay|pmt|check|chk)|carrier|insurance payment|^ins$/.test(t)) {
    return cents < 0 ? { kind: "refund", amountCents: abs } : { kind: "insurance_payment", amountCents: -abs };
  }
  if (/pay|pmt|cash|check|chk|credit card|visa|master|amex|discover|eft/.test(t)) {
    return cents < 0 ? { kind: "refund", amountCents: abs } : { kind: "payment", amountCents: -abs };
  }
  if (/adj|discount|write.?off|courtesy|finance|late|credit|debit/.test(t)) {
    if (/credit|discount|write.?off|courtesy|\(-\)/.test(t)) return { kind: "adjustment", amountCents: -abs };
    if (/finance|late|debit|charge|\(\+\)/.test(t)) return { kind: "adjustment", amountCents: abs };
    return { kind: "adjustment", amountCents: cents };
  }
  if (/proc|charge|service|fee|tx|treatment/.test(t)) return { kind: "charge", amountCents: cents };
  return null;
}

export function parseMethod(raw: string, type = ""): "cash" | "check" | "card" | "eft" | "other" {
  const s = `${raw} ${type}`.toLowerCase();
  if (/cash/.test(s)) return "cash";
  if (/check|chk|cheque/.test(s)) return "check";
  if (/card|visa|master|amex|discover|debit|cc\b/.test(s)) return "card";
  if (/eft|ach|electronic|wire|era/.test(s)) return "eft";
  return "other";
}

export function parseRelationship(raw: string): "self" | "spouse" | "child" | "other" {
  const s = raw.trim().toLowerCase();
  if (!s || s === "self" || s === "s" || s === "subscriber" || s === "insured") return "self";
  if (/spouse|wife|husband|partner/.test(s)) return "spouse";
  if (/child|son|daughter|dependent|dep/.test(s)) return "child";
  return "other";
}

export function parseOrdinal(raw: string): 1 | 2 | null {
  const s = raw.trim().toLowerCase();
  if (!s || s === "1" || s.startsWith("prim") || s === "p") return 1;
  if (s === "2" || s.startsWith("sec") || s === "s") return 2;
  return null;
}

/** "6M", "6 months", "6", "1Y", "12 mo" -> months. */
export function parseIntervalMonths(raw: string): number | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  const m = /^(\d{1,3})\s*(y|yr|yrs|year|years|m|mo|mos|month|months|w|wk|wks|week|weeks)?$/.exec(s);
  if (!m) return null;
  const n = +m[1];
  if (!m[2] || m[2].startsWith("m")) return n || null;
  if (m[2].startsWith("y")) return n * 12;
  return Math.max(1, Math.round(n / 4.345)); // weeks
}

/** Which standard recall type an old-system type name means. */
export function standardRecallType(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  if (/perio|maint|^pm$/.test(s)) return "Perio maintenance";
  if (/bw|bite/.test(s)) return "Bitewing x-rays";
  if (/fmx|pano|full|pan\b/.test(s)) return "Full-mouth / pano x-rays";
  if (/pro|clean|recall|hyg|adult|child|exam|routine/.test(s)) return "Cleaning & exam";
  return null;
}

type Category = "diagnostic" | "preventive" | "restorative" | "endodontics" | "periodontics" | "prosthodontics" | "oral_surgery" | "orthodontics" | "adjunctive";

/** CDT code family by its first digit (D0xxx diagnostic … D9xxx adjunctive). */
export function guessCategory(code: string): Category {
  const m = /^D(\d)/i.exec(code.trim());
  const d = m ? +m[1] : 9;
  return (["diagnostic", "preventive", "restorative", "endodontics", "periodontics", "prosthodontics", "prosthodontics", "oral_surgery", "orthodontics", "adjunctive"] as const)[d];
}

export function formatPhone(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  const d = s.replace(/\D/g, "");
  const ten = d.length === 11 && d.startsWith("1") ? d.slice(1) : d;
  return ten.length === 10 ? `(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}` : s;
}
