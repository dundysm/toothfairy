"use server";

import { cookies, headers } from "next/headers";
import { refresh } from "next/cache";
import { getDb } from "@/db";
import { FormError, packetByToken, submitForm, verifyBirthDate } from "@/db/forms";
import { isISODate } from "@/lib/dates";
import type { FormAnswers } from "@/lib/forms";

/*
 * Public patient-form actions. The link alone shows nothing personal: the
 * patient must confirm their birth date, which sets an httpOnly cookie tied
 * to that packet (its hash is stored on the packet).
 */

const cookieName = (packetId: number) => `tff_${packetId}`;

export async function confirmBirthDate(token: string, dob: string): Promise<{ ok: boolean; error?: string }> {
  try {
    if (!isISODate(dob)) return { ok: false, error: "Enter your date of birth" };
    const db = await getDb();
    const { packetId, secret } = await verifyBirthDate(db, token, dob);
    (await cookies()).set(cookieName(packetId), secret, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/forms", maxAge: 60 * 60 * 4 });
    refresh();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof FormError ? e.message : "Something went wrong. Please try again." };
  }
}

export async function sendForm(token: string, input: { templateId: number; answers: FormAnswers; signature: string | null; signedName: string | null }): Promise<{ ok: true; packetComplete: boolean } | { ok: false; error: string }> {
  try {
    const db = await getDb();
    const found = await packetByToken(db, token);
    if (!found) return { ok: false, error: "This link isn't valid." };
    const secret = (await cookies()).get(cookieName(found.packet.id))?.value;
    const h = await headers();
    const r = await submitForm(db, token, secret, input, { ip: h.get("x-forwarded-for")?.split(",")[0].trim() ?? null, userAgent: h.get("user-agent") });
    return { ok: true, packetComplete: r.packetComplete };
  } catch (e) {
    return { ok: false, error: e instanceof FormError ? e.message : "Something went wrong. Please try again." };
  }
}
