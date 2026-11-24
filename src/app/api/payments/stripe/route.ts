import { and, eq } from "drizzle-orm";
import { getDb, schema as s } from "@/db";
import { completeOnlinePayment } from "@/db/online-payments";
import { stripeProcessor, stripeSessionStatus, stripeSignatureValid } from "@/jobs/payments";

/*
 * Stripe's webhook (endpoint secret in STRIPE_WEBHOOK_SECRET). Listens for
 * checkout.session.completed / async_payment_succeeded (post the payment),
 * async_payment_failed and expired. For Connect, subscribe to events on
 * connected accounts too.
 */
export async function POST(req: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !process.env.STRIPE_SECRET_KEY) return new Response("Stripe isn't set up on this server", { status: 503 });
  const raw = await req.text();
  if (!stripeSignatureValid(secret, req.headers.get("stripe-signature"), raw)) return new Response("Bad signature", { status: 400 });
  let event: { type?: string; account?: string; data?: { object?: Record<string, unknown> } };
  try {
    event = JSON.parse(raw);
  } catch {
    return new Response("Bad JSON", { status: 400 });
  }
  const session = event.data?.object;
  if (!session || typeof session.id !== "string") return Response.json({ ignored: true });
  const db = await getDb();
  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
    const status = stripeSessionStatus(session);
    if (status.status !== "paid") return Response.json({ waiting: true }); // bank debits etc. settle later
    // the session in the event doesn't carry the card; ask for it (best effort)
    const full = (await stripeProcessor(process.env.STRIPE_SECRET_KEY).checkoutStatus(session.id, event.account ?? null)) ?? status;
    const r = await completeOnlinePayment(db, { sessionId: session.id }, full);
    return Response.json({ posted: r.posted });
  }
  if (event.type === "checkout.session.expired" || event.type === "checkout.session.async_payment_failed") {
    await db
      .update(s.onlinePayments)
      .set({ status: event.type === "checkout.session.expired" ? "expired" : "failed" })
      .where(and(eq(s.onlinePayments.sessionId, session.id), eq(s.onlinePayments.status, "pending")));
  }
  return Response.json({ received: true });
}
