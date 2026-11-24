"use server";

import { cookies, headers } from "next/headers";
import { refresh } from "next/cache";
import { getDb } from "@/db";
import { statementByToken, StatementLinkError, statementSessionMatches, verifyStatementBirthDate } from "@/db/estatements";
import { PaymentError, startStatementPayment } from "@/db/online-payments";
import { getProcessor } from "@/jobs/payments";
import { isISODate } from "@/lib/dates";
import { publicBaseUrl } from "@/server/recall";

/* Public: an emailed/texted statement opens after the account holder's birth date matches (httpOnly cookie tied to that statement). */

export async function confirmStatementBirthDate(token: string, dob: string): Promise<{ ok: boolean; error?: string }> {
  try {
    if (!isISODate(dob)) return { ok: false, error: "Enter the date of birth" };
    const db = await getDb();
    const { statementId, secret } = await verifyStatementBirthDate(db, token, dob);
    (await cookies()).set(`tfs_${statementId}`, secret, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/s", maxAge: 60 * 60 });
    refresh();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof StatementLinkError ? e.message : "Something went wrong. Please try again." };
  }
}

/** Pay button: starts checkout at the card processor and returns where to send the patient. */
export async function payStatement(token: string, amountCents: number): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  try {
    const db = await getDb();
    const found = await statementByToken(db, token);
    if (!found || found.expired) return { ok: false, error: "This link has expired. Please call the office." };
    const secret = (await cookies()).get(`tfs_${found.statement.id}`)?.value;
    if (!statementSessionMatches(found.statement, secret)) return { ok: false, error: "Please confirm the date of birth again." };
    const baseUrl = await publicBaseUrl();
    const h = await headers();
    const r = await startStatementPayment(db, getProcessor(baseUrl), found.practice, found.statement, amountCents, { baseUrl, token, ip: h.get("x-forwarded-for")?.split(",")[0].trim() ?? null });
    return { ok: true, url: r.url };
  } catch (e) {
    return { ok: false, error: e instanceof PaymentError ? e.message : "Something went wrong. Please try again." };
  }
}
