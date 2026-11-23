"use server";

import { getDb } from "@/db";
import { unsubscribeByToken } from "@/db/email";

export async function unsubscribe(token: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const r = await unsubscribeByToken(await getDb(), token);
    return r ? { ok: true } : { ok: false, error: "This link isn't valid." };
  } catch {
    return { ok: false, error: "Something went wrong. Please try again." };
  }
}
