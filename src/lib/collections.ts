/*
 * Collections: stages an account moves through, promises to pay, and the
 * letters the office prints. Client-safe (no database).
 */

export type Stage = "working" | "final_notice" | "agency" | "closed";
export const STAGE_LABEL: Record<Stage, string> = {
  working: "Working",
  final_notice: "Final notice sent",
  agency: "At collection agency",
  closed: "Closed",
};

export type LetterKey = "reminder" | "past_due" | "final";
export const LETTER_KEYS: LetterKey[] = ["reminder", "past_due", "final"];
export const LETTER_LABEL: Record<LetterKey, string> = { reminder: "Friendly reminder", past_due: "Past due notice", final: "Final notice" };
export type CollectionLetters = Record<LetterKey, { title: string; body: string }>;

/** Pay-by date printed on letters: this many days after the letter. */
export const LETTER_PAY_DAYS = 14;

export const LETTER_TOKENS: [string, string][] = [
  ["{first}", "first name"],
  ["{name}", "full name"],
  ["{account}", "account number"],
  ["{balance}", "account balance"],
  ["{past_due}", "part more than 30 days old"],
  ["{pay_by}", `pay-by date (${LETTER_PAY_DAYS} days out)`],
  ["{practice}", "practice name"],
  ["{phone}", "practice phone"],
];

export const DEFAULT_LETTERS: CollectionLetters = {
  reminder: {
    title: "A friendly reminder about your account",
    body: "Dear {first},\n\nOur records show a balance of {balance} on your account, and {past_due} of it is more than 30 days old. If you have already sent a payment, thank you, and please disregard this letter.\n\nIf you have questions about your bill or would like to set up a payment plan, please call us at {phone}. We are glad to help.\n\nSincerely,\n{practice}",
  },
  past_due: {
    title: "Your account is past due",
    body: "Dear {first},\n\nYour account balance of {balance} is past due ({past_due} of it is more than 30 days old). Please send payment by {pay_by}, or call us at {phone} to talk about a payment plan.\n\nSincerely,\n{practice}",
  },
  final: {
    title: "Final notice",
    body: "Dear {first},\n\nDespite our earlier statements and letters, your account still shows an unpaid balance of {balance}. Please pay this balance in full by {pay_by}, or call us at {phone} before then to make other arrangements.\n\nIf we do not hear from you by {pay_by}, we may refer your account to a collection agency.\n\nSincerely,\n{practice}",
  },
};

export function practiceLetters(custom: Partial<CollectionLetters> | null | undefined): CollectionLetters {
  const out = { ...DEFAULT_LETTERS };
  for (const k of LETTER_KEYS) {
    const c = custom?.[k];
    if (c?.title?.trim() && c.body?.trim()) out[k] = { title: c.title.trim(), body: c.body.trim() };
  }
  return out;
}

/** Fill {tokens}; unknown tokens are left as typed so a typo is visible on the preview. */
export function fillLetter(text: string, vars: Record<string, string>) {
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? vars[k] : m));
}

export type PromiseStatus = "open" | "kept" | "broken";

/** A promise is kept once payments since it was made reach the amount; broken if the day passes first. */
export function promiseStatus(p: { promiseCents: number | null; promiseOn: string | null }, paidSinceCents: number, today: string): PromiseStatus | null {
  if (!p.promiseCents || !p.promiseOn) return null;
  if (paidSinceCents >= p.promiseCents) return "kept";
  return today > p.promiseOn ? "broken" : "open";
}
