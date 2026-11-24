import { timingSafeEqual } from "node:crypto";
import { getDb, schema as s } from "@/db";
import { runReminders } from "@/jobs/reminders";
import { runPlanCharges } from "@/db/payment-plans";
import { todayISO } from "@/lib/dates";

/*
 * Cron entry point: run reminders for every practice, and post payment plan
 * interest / late fees that have come due (idempotent). Call it every 15
 * minutes with `Authorization: Bearer $CRON_SECRET` (Vercel Cron sends this
 * header automatically when CRON_SECRET is set). Disabled until the secret is set.
 */

function authorized(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

async function handle(req: Request) {
  if (!process.env.CRON_SECRET) return Response.json({ error: "Set CRON_SECRET to enable scheduled reminders" }, { status: 503 });
  if (!authorized(req)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const db = await getDb();
  const practices = await db.select().from(s.practices);
  const baseUrl = process.env.TOOTHFAIRY_PUBLIC_URL ?? new URL(req.url).origin;
  const results = [];
  for (const p of practices) {
    try {
      const reminders = await runReminders(db, p, { baseUrl });
      const today = todayISO(p.timezone);
      // a closed day can't take postings; charges wait for the first open day
      const planCharges = p.closedThrough && today <= p.closedThrough ? null : await runPlanCharges(db, p, today, null);
      results.push({ practiceId: p.id, ...reminders, planCharges });
    } catch (e) {
      results.push({ practiceId: p.id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return Response.json({ results });
}

export const GET = handle;
export const POST = handle;
