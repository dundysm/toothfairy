import { getDb } from "@/db";
import { parseEmailEvents, recordEmailEvent } from "@/db/email";
import { webhookAuthorized } from "../auth";

/*
 * Deliveries, bounces and spam complaints from the email provider. Protected
 * by EMAIL_WEBHOOK_SECRET, sent as "Authorization: Bearer <secret>" or as the
 * password of basic auth (https://hooks:<secret>@your-server/api/email/events,
 * which is how Amazon SNS can carry it).
 *
 * Body: {type: "delivered"|"bounce"|"complaint", email, messageId?, permanent?,
 * detail?} or a list of them, or Amazon SES notifications through SNS.
 */

const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/;

export async function POST(req: Request) {
  const secret = process.env.EMAIL_WEBHOOK_SECRET;
  if (!secret) return new Response("Email events aren't set up on this server (EMAIL_WEBHOOK_SECRET)", { status: 503 });
  if (!webhookAuthorized(req.headers.get("authorization"), secret)) return new Response("Unauthorized", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="email-events"' } });
  let body: unknown;
  try {
    body = JSON.parse(await req.text()); // SNS sends JSON as text/plain
  } catch {
    return new Response("Expected JSON", { status: 400 });
  }
  // Amazon SNS asks once to confirm the subscription
  const o = body as { Type?: string; SubscribeURL?: string };
  if (o?.Type === "SubscriptionConfirmation" && o.SubscribeURL) {
    const u = new URL(o.SubscribeURL);
    if (u.protocol !== "https:" || !SNS_HOST.test(u.hostname)) return new Response("Unexpected subscription URL", { status: 400 });
    const r = await fetch(u);
    return new Response(r.ok ? "Subscribed" : "Couldn't confirm", { status: r.ok ? 200 : 502 });
  }
  const events = parseEmailEvents(body);
  const db = await getDb();
  let matched = 0;
  for (const ev of events) if ((await recordEmailEvent(db, ev)).matched) matched++;
  return Response.json({ received: events.length, matched });
}
