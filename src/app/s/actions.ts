"use server";

import { cookies } from "next/headers";
import { refresh } from "next/cache";
import { getDb } from "@/db";
import { StatementLinkError, verifyStatementBirthDate } from "@/db/estatements";
import { isISODate } from "@/lib/dates";

/* Public: an emailed statement opens after the account holder's birth date matches (httpOnly cookie tied to that statement). */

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
