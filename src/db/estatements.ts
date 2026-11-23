import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq } from "drizzle-orm";
import * as s from "./schema";
import type { AnyDb } from "./recall-setup";
import { findSuppression } from "./email";
import { deliver, linkBase } from "../jobs/deliver";
import { emailBlocker } from "../lib/email";

/*
 * Emailed statements. The email carries no money amounts or account details,
 * just a link; the statement opens after the account holder's birth date
 * matches (five wrong tries lock the link), like patient forms.
 */

const sha = (t: string) => createHash("sha256").update(t).digest("hex");
export class StatementLinkError extends Error {}
export const STATEMENT_LINK_DAYS = 90;
const MAX_ATTEMPTS = 5;

type Practice = typeof s.practices.$inferSelect;

/** Email one saved statement. On failure the statement stays a printed one. */
export async function emailStatement(db: AnyDb, practice: Practice, statementId: number, opts: { userId: number | null; baseUrl?: string | null; now?: Date }) {
  const now = opts.now ?? new Date();
  const [row] = await db
    .select({ st: s.statements, g: s.patients })
    .from(s.statements)
    .innerJoin(s.patients, eq(s.patients.id, s.statements.guarantorId))
    .where(and(eq(s.statements.practiceId, practice.id), eq(s.statements.id, statementId)));
  if (!row) return { ok: false as const, error: "Statement not found" };
  const { g } = row;
  const blocker = emailBlocker(g, g.email ? await findSuppression(db, practice.id, g.email) : null);
  if (blocker) return { ok: false as const, error: `Can't email ${g.firstName} ${g.lastName}'s statement: ${blocker}` };

  const base = linkBase(opts.baseUrl);
  if (!base) return { ok: false as const, error: "Set TOOTHFAIRY_PUBLIC_URL so statement links point at this server" };
  const token = randomBytes(18).toString("base64url");
  await db
    .update(s.statements)
    .set({ viewTokenHash: sha(token), viewSessionHash: null, viewAttempts: 0, viewExpiresAt: new Date(now.getTime() + STATEMENT_LINK_DAYS * 86_400_000) })
    .where(eq(s.statements.id, statementId));
  const first = g.preferredName ?? g.firstName;
  const phone = practice.phone ? ` Questions about your bill? Call us at ${practice.phone}.` : "";
  const body = `Hi ${first},\n\nYour statement from ${practice.name} is ready.\n\nView your statement: ${base}/s/${token}\n\nYou'll be asked for the account holder's date of birth.${phone}\n\nThank you,\n${practice.name}`;
  const r = await deliver(db, { practiceId: practice.id, patientId: g.id, purpose: "statement", createdBy: opts.userId }, { channel: "email", to: g.email!.trim(), subject: `Your statement from ${practice.name}`, body }, { now, baseUrl: opts.baseUrl });
  if (!r.ok) {
    await db.update(s.statements).set({ viewTokenHash: null, viewExpiresAt: null }).where(eq(s.statements.id, statementId));
    return { ok: false as const, error: r.error ?? "Couldn't send" };
  }
  await db.update(s.statements).set({ method: "email", emailedTo: g.email!.trim() }).where(eq(s.statements.id, statementId));
  return { ok: true as const, communicationId: r.id };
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
