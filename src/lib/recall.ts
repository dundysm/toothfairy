/*
 * Recall (continuing care) and reminder rules. Pure functions: no database,
 * no clock — callers pass "today" and "now" so everything here is testable.
 */

import { addDays, daysBetween } from "./dates";

/** Add calendar months, clamping to the month's last day (Jan 31 + 1 month = Feb 28/29). */
export function addMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

export type DueInput = {
  lastDone: string | null; // most recent completed qualifying procedure
  intervalMonths: number;
  dueOverride: string | null;
  overrideSetOn: string | null;
  assignedOn: string;
};

export type DueSource = "override" | "history" | "assigned";

/**
 * When a patient is due. A hand-set date wins until a qualifying procedure is
 * completed after it was set; then the clock runs from that visit again.
 * Never done here: due from the day they were put on the recall.
 */
export function computeDue(r: DueInput): { due: string; source: DueSource } {
  if (r.dueOverride && (!r.lastDone || !r.overrideSetOn || r.lastDone <= r.overrideSetOn)) {
    return { due: r.dueOverride, source: "override" };
  }
  if (r.lastDone) return { due: addMonths(r.lastDone, r.intervalMonths), source: "history" };
  return { due: r.assignedOn, source: "assigned" };
}

/** Days until due (negative = overdue). */
export function daysUntil(today: string, due: string) {
  return daysBetween(today, due);
}

// ---------------------------------------------------------------- reminder timing

/** Automatic messages only go out in these local hours (no 6 AM texts). */
export const QUIET_START_MIN = 21 * 60; // 9 PM
export const QUIET_END_MIN = 8 * 60; // 8 AM

export function inQuietHours(nowMin: number) {
  return nowMin >= QUIET_START_MIN || nowMin < QUIET_END_MIN;
}

/** Minutes from now (local wall clock) until an appointment starts. */
export function minutesUntil(today: string, nowMin: number, date: string, startMin: number) {
  return daysBetween(today, date) * 1440 + startMin - nowMin;
}

/**
 * Which appointment reminder (if any) to send now. A rule is due once the
 * appointment is within its lead time. If a closer reminder has already gone
 * out (e.g. the visit was booked yesterday for tomorrow morning), the earlier
 * ones are skipped for good. At most one reminder per appointment per run:
 * the closest one.
 */
export function appointmentRuleToSend(
  rules: { id: number; leadHours: number }[],
  minutesAway: number,
  sentRuleIds: Set<number>,
): number | null {
  if (minutesAway <= 0) return null;
  const sentLeads = rules.filter((r) => sentRuleIds.has(r.id)).map((r) => r.leadHours);
  const candidates = rules
    .filter((r) => !sentRuleIds.has(r.id) && minutesAway <= r.leadHours * 60)
    .filter((r) => !sentLeads.some((l) => l <= r.leadHours))
    .sort((a, b) => a.leadHours - b.leadHours);
  return candidates[0]?.id ?? null;
}

/** A recall rule keeps trying for this many days after its date, then gives up (no stale "2 weeks before" notes). */
export const RECALL_RULE_WINDOW_DAYS = 30;

/** leadDays before the due date (negative = after it). */
export function recallRuleFires(today: string, due: string, leadDays: number) {
  const start = addDays(due, -leadDays);
  return today >= start && today < addDays(start, RECALL_RULE_WINDOW_DAYS);
}

// ---------------------------------------------------------------- channel + content

export type Reachable = {
  phone: string | null;
  email: string | null;
  textOk: boolean;
  emailOk: boolean;
  contactPref: "text" | "email" | "phone" | null;
};

export type ChannelChoice = { channel: "sms" | "email"; to: string } | { channel: null; reason: string };

/** US numbers to E.164; anything else is not textable. */
export function toE164(phone: string | null): string | null {
  if (!phone) return null;
  const d = phone.replace(/\D/g, "");
  if (d.length === 10 && /^[2-9]/.test(d)) return `+1${d}`;
  if (d.length === 11 && d.startsWith("1") && /^[2-9]/.test(d.slice(1))) return `+${d}`;
  return null;
}

export function resolveChannel(want: "preferred" | "sms" | "email", p: Reachable): ChannelChoice {
  const sms = (): ChannelChoice => {
    if (!p.textOk) return { channel: null, reason: "no text consent" };
    const to = toE164(p.phone);
    return to ? { channel: "sms", to } : { channel: null, reason: "no mobile number" };
  };
  const email = (): ChannelChoice => {
    if (!p.emailOk) return { channel: null, reason: "opted out of email" };
    return p.email ? { channel: "email", to: p.email } : { channel: null, reason: "no email" };
  };
  if (want === "sms") return sms();
  if (want === "email") return email();
  if (p.contactPref === "phone") return { channel: null, reason: "prefers a phone call" };
  const order = p.contactPref === "email" ? [email, sms] : [sms, email];
  const first = order[0]();
  if (first.channel) return first;
  const second = order[1]();
  return second.channel ? second : first;
}

export const TEMPLATE_TOKENS = [
  ["first_name", "Patient's preferred or first name"],
  ["patient", "Patient's full name"],
  ["date", "Appointment date, e.g. Tue, Nov 24"],
  ["time", "Appointment time, e.g. 9:00 AM"],
  ["provider", "Dentist or hygienist"],
  ["confirm_link", "Link that confirms the appointment"],
  ["recall", "Recall name, e.g. Cleaning & exam"],
  ["due_date", "Recall due date"],
  ["practice", "Practice name"],
  ["practice_phone", "Practice phone"],
  ["benefits", "Insurance that could still go toward planned treatment this year"],
  ["renews", "When insurance benefits renew, e.g. January 1"],
] as const;

export type TemplateVars = Partial<Record<(typeof TEMPLATE_TOKENS)[number][0], string>>;

/** Replace {token}s. Unknown tokens stay visible so a typo is noticed in the preview, not by a patient. */
export function renderTemplate(tpl: string, vars: TemplateVars): string {
  return tpl.replace(/\{([a-z_]+)\}/g, (m, k: string) => (k in vars && vars[k as keyof TemplateVars] != null ? vars[k as keyof TemplateVars]! : m));
}

export function unknownTokens(tpl: string): string[] {
  const known = new Set<string>(TEMPLATE_TOKENS.map(([k]) => k));
  return [...new Set([...tpl.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1]).filter((k) => !known.has(k)))];
}

// GSM-7 basic set (what fits 160 chars per text); anything else forces UCS-2 (70 per text).
const GSM = new Set(
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà".split(""),
);
const GSM_EXT = new Set("^{}\\[~]|€".split(""));

/** How many texts a message costs. */
export function smsSegments(text: string): { segments: number; unicode: boolean; length: number } {
  const chars = [...text];
  const unicode = chars.some((c) => !GSM.has(c) && !GSM_EXT.has(c));
  if (unicode) {
    const n = chars.length;
    return { segments: n <= 70 ? 1 : Math.ceil(n / 67), unicode, length: n };
  }
  const n = chars.reduce((a, c) => a + (GSM_EXT.has(c) ? 2 : 1), 0);
  return { segments: n <= 160 ? 1 : Math.ceil(n / 153), unicode, length: n };
}

/** "2026-11-24" -> "Tue, Nov 24" */
export function friendlyDate(iso: string) {
  return new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
}

export const CONTACT_OUTCOMES = {
  scheduled: "Scheduled",
  reached: "Talked — will call back",
  left_message: "Left message",
  no_answer: "No answer",
  wrong_number: "Wrong number",
  declined: "Declined for now",
} as const;

/** Starting texts for follow-up messages that aren't recall reminders (ids are negative: not stored). */
export const FOLLOWUP_TEMPLATES = {
  treatment: [
    {
      id: -1,
      name: "Treatment follow-up",
      smsBody: "Hi {first_name}, this is {practice}. Your recommended treatment isn't scheduled yet. Call {practice_phone} and we'll find a time that works.",
      emailSubject: "Your treatment at {practice}",
      emailBody:
        "Hi {first_name},\n\nWhen you were last in, the doctor recommended treatment that we haven't scheduled yet. Putting it off can make it bigger and more costly later.\n\nCall us at {practice_phone} and we'll find a time that works for you, and go over what your insurance covers.\n\n{practice}",
    },
    {
      id: -3,
      name: "Use your benefits before they renew",
      smsBody: "Hi {first_name}, {practice} here. Your dental benefits renew {renews}, and about {benefits} could still go to your treatment. Call {practice_phone}.",
      emailSubject: "Your dental benefits renew {renews}",
      emailBody:
        "Hi {first_name},\n\nYour dental insurance benefits renew on {renews}. Based on the plan details we have, about {benefits} of this year's benefits could still go toward the treatment the doctor recommended. Whatever isn't used by then doesn't carry over.\n\nCall us at {practice_phone} to book before the end of the year. Insurance amounts are estimates; your plan makes the final decision when the claim is processed.\n\n{practice}",
    },
  ],
  asap: [
    {
      id: -2,
      name: "Earlier time offer",
      smsBody: "Hi {first_name}, {practice} here. An earlier time opened up: {date} at {time} with {provider}. Want it? Call {practice_phone}.",
      emailSubject: "An earlier appointment opened up",
      emailBody: "Hi {first_name},\n\nYou asked us to let you know if an earlier time came up. One just did: {date} at {time} with {provider}.\n\nIf you'd like it, call us at {practice_phone}. It goes to the first person who takes it.\n\n{practice}",
    },
  ],
};
