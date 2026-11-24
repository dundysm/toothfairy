import { eq } from "drizzle-orm";
import { getDb, schema as s } from "@/db";
import { completeOnlinePayment } from "@/db/online-payments";

/** The test checkout finishing (development only, no card processor configured). Returns where to send the patient. */
export async function finishDevCheckout(sessionId: string, how: "pay" | "cancel") {
  if (process.env.NODE_ENV === "production" || process.env.STRIPE_SECRET_KEY) return null;
  const db = await getDb();
  const [op] = await db.select().from(s.onlinePayments).where(eq(s.onlinePayments.sessionId, sessionId));
  if (!op || op.processor !== "dev") return null;
  if (how === "pay") {
    await completeOnlinePayment(db, { id: op.id }, { processorPaymentId: `dev_pi_${op.id}`, cardBrand: "test", cardLast4: null });
    return op.successUrl;
  }
  await db.update(s.onlinePayments).set({ status: "expired" }).where(eq(s.onlinePayments.id, op.id));
  return op.cancelUrl;
}
