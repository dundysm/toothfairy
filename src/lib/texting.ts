/*
 * Two-way texting rules. Pure and client-safe: keyword handling, office-hours
 * check for auto-replies, phone formatting, and the provider's webhook
 * signature (Twilio's scheme, which most SMS providers copy).
 */

import { dayOfWeek, type WeekHours } from "./availability";

// Carrier / CTIA opt-out and opt-in keywords. They only count when they are
// the whole message ("stop" does; "please stop by tomorrow" doesn't).
export const STOP_WORDS = ["stop", "stopall", "unsubscribe", "cancel", "end", "quit", "revoke", "optout", "opt out", "stop texting", "stop texts"];
export const START_WORDS = ["start", "unstop", "yes"]; // "yes" only re-subscribes a number that is opted out
export const HELP_WORDS = ["help", "info"];
export const CONFIRM_WORDS = ["c", "confirm", "confirmed", "yes", "y", "yep", "yeah", "yes confirm", "confirm appointment"];

export type InboundKind = "stop" | "start" | "help" | "confirm" | "message";

function bare(body: string) {
  return body
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s ]+/g, " ")
    .replace(/^[\s"'.,!?:;()*-]+|[\s"'.,!?:;()*-]+$/g, "")
    .trim();
}

/**
 * What a patient's text asks for. `optedOut`: the number is currently opted
 * out, so "yes" means "start texting me again" rather than "confirm".
 */
export function classifyInbound(body: string, optedOut: boolean): InboundKind {
  const b = bare(body);
  if (STOP_WORDS.includes(b)) return "stop";
  if (optedOut && START_WORDS.includes(b)) return "start";
  if (!optedOut && (b === "start" || b === "unstop")) return "start";
  if (HELP_WORDS.includes(b)) return "help";
  if (CONFIRM_WORDS.includes(b)) return "confirm";
  return "message";
}

/** "CANCEL" opts a number out (carriers require it), but a patient may have meant their appointment. */
export function maybeMeantAppointment(keyword: string | null) {
  return keyword != null && bare(keyword) === "cancel";
}

export type AutoReplyVars = { practice: string; phone: string };

export const KEYWORD_REPLIES = {
  stop: (v: AutoReplyVars) => `${v.practice}: you're unsubscribed and won't get more texts. Reply START to subscribe again.`,
  start: (v: AutoReplyVars) => `${v.practice}: you're subscribed to texts again. Reply STOP to opt out, HELP for help.`,
  help: (v: AutoReplyVars) => `${v.practice}: appointment reminders and messages from your dental office. Call ${v.phone} for help. Msg & data rates may apply. Reply STOP to opt out.`,
};

export const DEFAULT_AFTER_HOURS_REPLY = "Thanks for your text. Our office is closed right now; we'll reply when we're back. For a dental emergency, call {practice_phone}.";

export const DEFAULT_QUICK_REPLIES = [
  "Thanks! We'll see you then.",
  "We have an opening — call us at {practice_phone} or reply here with a time that works.",
  "Got it. Someone from our team will text you back shortly.",
  "Please call the office at {practice_phone} so we can help.",
];

/** Hours a texted auto-reply waits before it may go to the same number again. */
export const AUTO_REPLY_GAP_HOURS = 12;

/**
 * Is the office open? Uses the span from first opening to last closing, so
 * a lunch break doesn't trigger "we're closed" replies.
 */
export function officeOpen(hours: WeekHours | null | undefined, closedDates: string[], date: string, minutes: number) {
  if (closedDates.includes(date)) return false;
  const day = hours?.[String(dayOfWeek(date))] ?? [];
  if (!day.length) return false;
  const start = Math.min(...day.map((i) => i.start));
  const end = Math.max(...day.map((i) => i.end));
  return minutes >= start && minutes < end;
}

/** Last ten digits of a US number, for matching however it was typed. */
export function phoneKey(phone: string | null | undefined): string | null {
  const d = (phone ?? "").replace(/\D/g, "");
  return d.length >= 10 ? d.slice(-10) : null;
}

/** "+15550001111" -> "(555) 000-1111" */
export function formatPhone(phone: string | null | undefined): string {
  const k = phoneKey(phone);
  return k ? `(${k.slice(0, 3)}) ${k.slice(3, 6)}-${k.slice(6)}` : (phone ?? "");
}

/**
 * Who a number belongs to when it matches several patients (families share
 * phones): the patient the office last texted on it, else the guarantor who
 * owns the number, else nobody (staff pick).
 */
export function pickPatient(
  matches: { id: number; guarantorId: number | null; status: string }[],
  lastTexted: number | null,
): number | null {
  if (!matches.length) return null;
  if (lastTexted && matches.some((m) => m.id === lastTexted)) return lastTexted;
  const live = matches.filter((m) => m.status === "active");
  const pool = live.length ? live : matches;
  if (pool.length === 1) return pool[0].id;
  const guarantors = pool.filter((m) => m.guarantorId === m.id);
  return guarantors.length === 1 ? guarantors[0].id : null;
}

/** Map a provider's delivery status onto ours. */
export function deliveryStatus(providerStatus: string): "sent" | "delivered" | "failed" | null {
  switch (providerStatus.toLowerCase()) {
    case "delivered":
    case "read":
      return "delivered";
    case "failed":
    case "undelivered":
      return "failed";
    case "sent":
      return "sent";
    default:
      return null; // queued, sending, accepted: nothing new to record
  }
}
