import "server-only";
import { eq } from "drizzle-orm";
import { getDb, schema as s } from "@/db";
import { signatureValid, twilioConfig } from "@/jobs/transport";
import { toE164 } from "@/lib/recall";

/*
 * Shared checks for the SMS provider's webhooks. Each request must carry a
 * valid signature made with the provider's auth token over the exact public
 * URL (set TOOTHFAIRY_PUBLIC_URL when running behind a proxy).
 */

export type Verified = { ok: true; params: Map<string, string>; db: Awaited<ReturnType<typeof getDb>> } | { ok: false; response: Response };

export async function verifyWebhook(req: Request, path: string): Promise<Verified> {
  const cfg = twilioConfig();
  if (!cfg) return { ok: false, response: new Response("Texting provider not configured", { status: 503 }) };
  const form = await req.formData();
  const pairs: [string, string][] = [];
  for (const [k, v] of form.entries()) if (typeof v === "string") pairs.push([k, v]);
  const base = process.env.TOOTHFAIRY_PUBLIC_URL?.replace(/\/$/, "");
  const url = base ? base + path + new URL(req.url).search : req.url;
  if (!signatureValid(cfg.authToken, url, pairs, req.headers.get("x-twilio-signature"))) return { ok: false, response: new Response("Bad signature", { status: 403 }) };
  return { ok: true, params: new Map(pairs), db: await getDb() };
}

/** The practice a text was sent to: by its texting number, or the only practice on a single-practice install. */
export async function practiceForNumber(db: Awaited<ReturnType<typeof getDb>>, to: string | undefined) {
  const num = toE164(to ?? null) ?? to;
  if (num) {
    const [p] = await db.select().from(s.practices).where(eq(s.practices.smsNumber, num));
    if (p) return p;
  }
  const all = await db.select().from(s.practices).limit(2);
  return all.length === 1 ? all[0] : null;
}

export const twiml = () => new Response('<?xml version="1.0" encoding="UTF-8"?><Response></Response>', { headers: { "Content-Type": "text/xml" } });
