import { createHmac, timingSafeEqual } from "node:crypto";

/*
 * The card processor for patients paying online. Card numbers never touch
 * this server: the patient pays on the processor's hosted checkout page and
 * comes back. Only the amount and the practice name are sent, nothing about
 * the patient's care.
 *
 * Stripe: set STRIPE_SECRET_KEY (and STRIPE_WEBHOOK_SECRET for its webhook at
 * POST /api/payments/stripe). A practice with its own Stripe account (Connect)
 * puts its account id in Practice settings; payments then go to that account.
 *
 * Until a processor is configured:
 * - development / tests: a test checkout page in this app (no card, nothing charged);
 * - production: online payments are off.
 */

export type CheckoutRequest = {
  amountCents: number;
  /** what the card statement / checkout page says, e.g. "Payment to Smile Dental" */
  description: string;
  successUrl: string;
  cancelUrl: string;
  /** our online_payments id */
  reference: string;
  accountId?: string | null;
  idempotencyKey: string;
};

export type CheckoutStatus = { status: "open" | "paid" | "expired"; processorPaymentId?: string | null; cardBrand?: string | null; cardLast4?: string | null };

export interface Processor {
  name: "stripe" | "dev" | "none";
  /** Stripe key mode, for screens */
  mode?: "live" | "test";
  createCheckout(req: CheckoutRequest): Promise<{ ok: true; sessionId: string; url: string } | { ok: false; error: string }>;
  checkoutStatus(sessionId: string, accountId?: string | null): Promise<CheckoutStatus | null>;
}

type Fetch = typeof fetch;

export function stripeProcessor(secretKey: string, fetchImpl: Fetch = fetch): Processor {
  const call = async (method: "GET" | "POST", path: string, opts: { form?: URLSearchParams; accountId?: string | null; idempotencyKey?: string } = {}) => {
    const headers: Record<string, string> = { Authorization: `Bearer ${secretKey}`, "Stripe-Version": "2024-06-20" };
    if (opts.form) headers["Content-Type"] = "application/x-www-form-urlencoded";
    if (opts.accountId) headers["Stripe-Account"] = opts.accountId;
    if (opts.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;
    const res = await fetchImpl(`https://api.stripe.com${path}`, { method, headers, body: opts.form });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: { message?: string } };
    return { ok: res.ok, data };
  };
  return {
    name: "stripe",
    mode: secretKey.startsWith("sk_live_") || secretKey.startsWith("rk_live_") ? "live" : "test",
    async createCheckout(req) {
      const form = new URLSearchParams({
        mode: "payment",
        "line_items[0][quantity]": "1",
        "line_items[0][price_data][currency]": "usd",
        "line_items[0][price_data][unit_amount]": String(req.amountCents),
        "line_items[0][price_data][product_data][name]": req.description,
        success_url: req.successUrl,
        cancel_url: req.cancelUrl,
        client_reference_id: req.reference,
        "metadata[online_payment_id]": req.reference,
        "payment_intent_data[metadata][online_payment_id]": req.reference,
        "payment_intent_data[description]": req.description,
        "payment_method_types[0]": "card",
      });
      try {
        const r = await call("POST", "/v1/checkout/sessions", { form, accountId: req.accountId, idempotencyKey: req.idempotencyKey });
        if (r.ok && typeof r.data.id === "string" && typeof r.data.url === "string") return { ok: true, sessionId: r.data.id, url: r.data.url };
        return { ok: false, error: r.data.error?.message ?? "The card processor didn't accept the payment request" };
      } catch (e) {
        return { ok: false, error: `Couldn't reach the card processor: ${e instanceof Error ? e.message : String(e)}` };
      }
    },
    async checkoutStatus(sessionId, accountId) {
      try {
        const r = await call("GET", `/v1/checkout/sessions/${encodeURIComponent(sessionId)}?expand[]=payment_intent.latest_charge`, { accountId });
        if (!r.ok) return null;
        return stripeSessionStatus(r.data);
      } catch {
        return null;
      }
    },
  };
}

/** A Stripe Checkout Session object (from the API or a webhook) → our status. */
export function stripeSessionStatus(session: Record<string, unknown>): CheckoutStatus {
  const pi = session.payment_intent as string | { id?: string; latest_charge?: { payment_method_details?: { card?: { brand?: string; last4?: string } } } } | null | undefined;
  const card = typeof pi === "object" && pi ? pi.latest_charge?.payment_method_details?.card : undefined;
  const paid = session.payment_status === "paid" || session.payment_status === "no_payment_required";
  return {
    status: paid ? "paid" : session.status === "expired" ? "expired" : "open",
    processorPaymentId: typeof pi === "string" ? pi : (pi?.id ?? null),
    cardBrand: card?.brand ?? null,
    cardLast4: card?.last4 ?? null,
  };
}

/** The test checkout (development only): sessions are rows we already store, so this only makes ids and urls. */
export function devProcessor(baseUrl: string): Processor {
  return {
    name: "dev",
    mode: "test",
    async createCheckout(req) {
      const sessionId = `dev_cs_${req.reference}_${Math.random().toString(36).slice(2, 10)}`;
      return { ok: true, sessionId, url: `${baseUrl.replace(/\/$/, "")}/pay/dev/${sessionId}` };
    },
    async checkoutStatus() {
      return null; // the test checkout completes payments itself
    },
  };
}

const none: Processor = {
  name: "none",
  async createCheckout() {
    return { ok: false, error: "Online payments aren't set up" };
  },
  async checkoutStatus() {
    return null;
  },
};

export function getProcessor(baseUrl: string, env: Record<string, string | undefined> = process.env): Processor {
  if (env.STRIPE_SECRET_KEY) return stripeProcessor(env.STRIPE_SECRET_KEY);
  return env.NODE_ENV === "production" ? none : devProcessor(baseUrl);
}

/**
 * Stripe's webhook signature: header "t=<unix>,v1=<hex>[,v1=…]", HMAC-SHA256
 * of "<t>.<raw body>" with the endpoint secret. Rejects events older than
 * `toleranceSec` (replays).
 */
export function stripeSignatureValid(secret: string, header: string | null, rawBody: string, nowSec = Math.floor(Date.now() / 1000), toleranceSec = 300) {
  if (!header) return false;
  const parts = header.split(",").map((p) => p.trim().split("=") as [string, string]);
  const t = Number(parts.find(([k]) => k === "t")?.[1]);
  const sigs = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!Number.isFinite(t) || !sigs.length || Math.abs(nowSec - t) > toleranceSec) return false;
  const want = Buffer.from(createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex"));
  return sigs.some((s) => {
    const have = Buffer.from(s);
    return have.length === want.length && timingSafeEqual(have, want);
  });
}

export function stripeSignatureHeader(secret: string, rawBody: string, t = Math.floor(Date.now() / 1000)) {
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex")}`;
}
