import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq } from "drizzle-orm";
import * as s from "./schema";
import type { AnyDb } from "./recall-setup";
import { findSuppression } from "./email";
import { findConversation } from "./texting";
import { deliver, linkBase } from "../jobs/deliver";
import { emailBlocker, textBlocker } from "../lib/email";
import { toE164 } from "../lib/recall";

/*
 * Statements sent electronically: by email, by text, or both. The message
 * carries no money amounts or account details, just a link; the statement
 * opens after the account holder's birth date matches (five wrong tries lock
 * the link), like patient forms. When the practice takes payments online, the
 * statement page has a Pay button (text-to-pay).
 */

const sha = (t: string) => createHash("sha256").update(t).digest("hex");
export class StatementLinkError extends Error {}
export const STATEMENT_LINK_DAYS = 90;
const MAX_ATTEMPTS = 5;

type Practice = typeof s.practices.$inferSelect;
type Patient = typeof s.patients.$inferSelect;
export type Channel = "email" | "text";

/** Why each channel can't reach this guarantor (null = it can). */
export async function deliveryBlockers(db: AnyDb, practiceId: number, g: Patient) {
  const mobile = toE164(g.phone);
  const conv = mobile ? await findConversation(db, practiceId, mobile) : null;
  return {
    email: emailBlocker(g, g.email ? await findSuppression(db, practiceId, g.email) : null),
    text: textBlocker(g, mobile, !!conv?.optedOutAt),
    mobile,
  };
}

/**
 * Send one saved statement's link by the given channels (one link for all of
 * them; sending again replaces the old link). Channels that can't reach the
 * guarantor are reported, not sent. If none worked the statement stays a
 * printed one.
 */
export async function sendStatement(db: AnyDb, practice: Practice, statementId: number, opts: { channels: Channel[]; userId: number | null; baseUrl?: string | null; now?: Date }) {
  const now = opts.now ?? new Date();
  const [row] = await db
    .select({ st: s.statements, g: s.patients })
    .from(s.statements)
    .innerJoin(s.patients, eq(s.patients.id, s.statements.guarantorId))
    .where(and(eq(s.statements.practiceId, practice.id), eq(s.statements.id, statementId)));
  if (!row) return { ok: false as const, sent: [] as Channel[], errors: ["Statement not found"] };
  const { g } = row;
  const name = `${g.firstName} ${g.lastName}`;
  const blockers = await deliveryBlockers(db, practice.id, g);
  const errors: string[] = [];
  const usable = opts.channels.filter((c) => {
    const why = blockers[c];
    if (why) errors.push(`Can't ${c} ${name}'s statement: ${why}`);
    return !why;
  });
  const base = linkBase(opts.baseUrl);
  if (!base) return { ok: false as const, sent: [] as Channel[], errors: ["Set TOOTHFAIRY_PUBLIC_URL so statement links point at this server"] };
  if (!usable.length) return { ok: false as const, sent: [] as Channel[], errors };

  const token = randomBytes(18).toString("base64url");
  await db
    .update(s.statements)
    .set({ viewTokenHash: sha(token), viewSessionHash: null, viewAttempts: 0, viewExpiresAt: new Date(now.getTime() + STATEMENT_LINK_DAYS * 86_400_000) })
    .where(eq(s.statements.id, statementId));
  const url = `${base}/s/${token}`;
  const first = g.preferredName ?? g.firstName;
  const pay = practice.onlinePaymentsEnabled;
  const sent: Channel[] = [];
  const commIds: number[] = [];
  for (const c of usable) {
    if (c === "email") {
      const phone = practice.phone ? ` Questions about your bill? Call us at ${practice.phone}.` : "";
      const body = `Hi ${first},\n\nYour statement from ${practice.name} is ready.\n\n${pay ? "View and pay your statement" : "View your statement"}: ${url}\n\nYou'll be asked for the account holder's date of birth.${phone}\n\nThank you,\n${practice.name}`;
      const r = await deliver(db, { practiceId: practice.id, patientId: g.id, purpose: "statement", createdBy: opts.userId }, { channel: "email", to: g.email!.trim(), subject: `Your statement from ${practice.name}`, body }, { now, baseUrl: opts.baseUrl });
      if (r.ok) {
        sent.push("email");
        commIds.push(r.id);
      } else errors.push(`Couldn't email ${name}'s statement: ${r.error}`);
    } else {
      // short enough for one text with a typical practice name; the link itself is ~50 characters
      const body = `${first}, your statement from ${practice.name} is ready. ${pay ? "View & pay" : "View it"}: ${url}`;
      const r = await deliver(db, { practiceId: practice.id, patientId: g.id, purpose: "statement", createdBy: opts.userId }, { channel: "sms", to: blockers.mobile!, body }, { now });
      if (r.ok) {
        sent.push("text");
        commIds.push(r.id);
      } else errors.push(`Couldn't text ${name}'s statement: ${r.error}`);
    }
  }
  if (!sent.length) {
    await db.update(s.statements).set({ viewTokenHash: null, viewExpiresAt: null }).where(eq(s.statements.id, statementId));
    return { ok: false as const, sent, errors };
  }
  await db
    .update(s.statements)
    .set({
      method: sent.length === 2 ? "email+text" : sent[0],
      emailedTo: sent.includes("email") ? g.email!.trim() : row.st.emailedTo,
      textedTo: sent.includes("text") ? blockers.mobile : row.st.textedTo,
    })
    .where(eq(s.statements.id, statementId));
  return { ok: true as const, sent, errors, communicationIds: commIds };
}

/** Email one statement (kept for callers that only email). */
export async function emailStatement(db: AnyDb, practice: Practice, statementId: number, opts: { userId: number | null; baseUrl?: string | null; now?: Date }) {
  const r = await sendStatement(db, practice, statementId, { ...opts, channels: ["email"] });
  return r.ok ? { ok: true as const, communicationId: r.communicationIds[0] } : { ok: false as const, error: r.errors[0] ?? "Couldn't send" };
}

/** The channels a guarantor chose for statements. */
export function chosenChannels(g: Pick<Patient, "statementByEmail" | "statementByText">): Channel[] {
  return [...(g.statementByEmail ? (["email"] as const) : []), ...(g.statementByText ? (["text"] as const) : [])];
}

export async function statementByToken(db: AnyDb, token: string) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  const [row] = await db
    .select({ statement: s.statements, guarantor: s.patients, practice: s.practices })
    .from(s.statements)
    .innerJoin(s.patients, eq(s.patients.id, s.statements.guarantorId))
    .innerJoin(s.practices, eq(s.practices.id, s.statements.practiceId))
    .where(eq(s.statements.viewTokenHash, sha(token)));
  if (!row) return null;
  return { ...row, expired: !row.statement.viewExpiresAt || row.statement.viewExpiresAt.getTime() < Date.now(), locked: row.statement.viewAttempts >= MAX_ATTEMPTS };
}

/** Birth-date check; returns a secret for a cookie. */
export async function verifyStatementBirthDate(db: AnyDb, token: string, dob: string) {
  const found = await statementByToken(db, token);
  if (!found) throw new StatementLinkError("This link isn't valid.");
  if (found.expired) throw new StatementLinkError("This link has expired. Please call the office for a copy.");
  if (found.locked) throw new StatementLinkError("Too many tries. Please call the office.");
  const { statement: st, guarantor: g } = found;
  if (!g.birthDate || g.birthDate !== dob) {
    await db.update(s.statements).set({ viewAttempts: st.viewAttempts + 1 }).where(eq(s.statements.id, st.id));
    const left = MAX_ATTEMPTS - st.viewAttempts - 1;
    throw new StatementLinkError(left > 0 ? `That date of birth doesn't match our records. ${left} ${left === 1 ? "try" : "tries"} left.` : "Too many tries. Please call the office.");
  }
  const secret = randomBytes(24).toString("base64url");
  await db.update(s.statements).set({ viewSessionHash: sha(secret), viewAttempts: 0, viewedAt: st.viewedAt ?? new Date() }).where(eq(s.statements.id, st.id));
  if (!st.viewedAt) {
    await db.insert(s.auditEvents).values({ practiceId: st.practiceId, userId: null, actor: "Patient (statement link)", action: "view", entity: "statement", entityId: st.id, data: {} });
  }
  return { statementId: st.id, secret };
}

export function statementSessionMatches(st: { viewSessionHash: string | null }, secret: string | undefined) {
  if (!st.viewSessionHash || !secret) return false;
  const a = Buffer.from(st.viewSessionHash);
  const b = Buffer.from(sha(secret));
  return a.length === b.length && timingSafeEqual(a, b);
}
