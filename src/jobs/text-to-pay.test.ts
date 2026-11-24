import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { describe, expect, it } from "vitest";
import * as schema from "../db/schema";
import { sendStatement } from "../db/estatements";
import { accountBalance, completeOnlinePayment, payable, PaymentError, startStatementPayment, syncOnlinePayment } from "../db/online-payments";
import { receiveText } from "./inbound";
import { devProcessor, stripeProcessor, stripeSessionStatus, stripeSignatureHeader, stripeSignatureValid, type Processor } from "./payments";

const s = schema;
const BASE = "http://localhost:3100";

async function setup(opts: { pay?: boolean } = {}) {
  const db = drizzle(new PGlite(), { schema });
  await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  const [practice] = await db
    .insert(s.practices)
    .values({ name: "Smile Dental", timezone: "America/New_York", phone: "(919) 555-0100", smsNumber: "+19195550100", emailFromAddress: "hello@smile.test", onlinePaymentsEnabled: opts.pay ?? true })
    .returning();
  const P = practice.id;
  const [mom, kid] = await db
    .insert(s.patients)
    .values([
      { practiceId: P, chartNo: "1", firstName: "Maria", lastName: "Lopez", email: "maria@example.com", phone: "(919) 555-0111", textOk: true, birthDate: "1985-03-14", statementByEmail: true, statementByText: true },
      { practiceId: P, chartNo: "2", firstName: "Leo", lastName: "Lopez" },
    ])
    .returning();
  await db.update(s.patients).set({ guarantorId: mom.id }).where(eq(s.patients.id, mom.id));
  await db.update(s.patients).set({ guarantorId: mom.id }).where(eq(s.patients.id, kid.id));
  // the kid's older charge first, then mom's
  await db.insert(s.ledgerEntries).values([
    { practiceId: P, patientId: kid.id, guarantorId: mom.id, kind: "charge", amountCents: 8000, postedOn: "2026-09-01", description: "D1120" },
    { practiceId: P, patientId: mom.id, guarantorId: mom.id, kind: "charge", amountCents: 12000, postedOn: "2026-10-15", description: "D0120 + D1110" },
  ]);
  const [st] = await db
    .insert(s.statements)
    .values({
      practiceId: P,
      guarantorId: mom.id,
      statementDate: "2026-11-23",
      dueDate: "2026-12-14",
      periodStart: "2026-08-23",
      previousBalanceCents: 0,
      balanceCents: 20000,
      pendingInsuranceCents: 5000,
      amountDueCents: 15000,
      aging: { current: 12000, d31_60: 0, d61_90: 8000, over90: 0 },
      lines: [],
    })
    .returning();
  const comms = async () => db.select().from(s.communications).orderBy(s.communications.id);
  const reload = async () => (await db.select().from(s.practices).where(eq(s.practices.id, P)))[0];
  return { db, practice, P, mom, kid, st, comms, reload };
}

const tokenFrom = (body: string) => body.match(/\/s\/([A-Za-z0-9_-]+)/)![1];

describe("texted statements", () => {
  it("sends one link by email and text, saying 'pay' when payments are on", async () => {
    const { db, practice, st, comms } = await setup();
    const r = await sendStatement(db, practice, st.id, { channels: ["email", "text"], userId: null, baseUrl: BASE });
    expect(r).toMatchObject({ ok: true, sent: ["email", "text"], errors: [] });
    const [email, text] = await comms();
    expect(email).toMatchObject({ channel: "email", purpose: "statement" });
    expect(email.body).toContain("View and pay your statement: http://localhost:3100/s/");
    expect(text).toMatchObject({ channel: "sms", purpose: "statement", toAddress: "+19195550111" });
    expect(text.body).toMatch(/^Maria, your statement from Smile Dental is ready\. View & pay: http:\/\/localhost:3100\/s\/[A-Za-z0-9_-]+$/);
    expect(text.body!.length).toBeLessThanOrEqual(160);
    expect(tokenFrom(text.body!)).toBe(tokenFrom(email.body!)); // one link for both
    const [row] = await db.select().from(s.statements).where(eq(s.statements.id, st.id));
    expect(row).toMatchObject({ method: "email+text", emailedTo: "maria@example.com", textedTo: "+19195550111" });
  });

  it("skips a number that texted STOP but still emails", async () => {
    const { db, practice, st, reload } = await setup({ pay: false });
    await receiveText(db, practice, { from: "+19195550111", body: "STOP" });
    const r = await sendStatement(db, await reload(), st.id, { channels: ["email", "text"], userId: null, baseUrl: BASE });
    expect(r.ok).toBe(true);
    expect(r.sent).toEqual(["email"]);
    expect(r.errors).toEqual(["Can't text Maria Lopez's statement: texted STOP"]);
    const [row] = await db.select().from(s.statements).where(eq(s.statements.id, st.id));
    expect(row.method).toBe("email");
  });
});

describe("paying a statement online", () => {
  it("offers the amount due (capped at today's balance), and checks the amount", async () => {
    const { db, practice, st } = await setup();
    expect(await payable(db, st)).toEqual({ balanceCents: 20000, suggestedCents: 15000 });
    const dev = devProcessor(BASE);
    await expect(startStatementPayment(db, dev, practice, st, 50, { baseUrl: BASE, token: "tok" })).rejects.toThrow("at least $1.00");
    await expect(startStatementPayment(db, dev, practice, st, 20001, { baseUrl: BASE, token: "tok" })).rejects.toThrow("more than the account balance ($200.00)");
    await expect(startStatementPayment(db, dev, { ...practice, onlinePaymentsEnabled: false }, st, 5000, { baseUrl: BASE, token: "tok" })).rejects.toBeInstanceOf(PaymentError);
  });

  it("posts the payment once, oldest charges first, and sends a receipt", async () => {
    const { db, practice, P, mom, kid, st, comms } = await setup();
    const start = await startStatementPayment(db, devProcessor(BASE), practice, st, 15000, { baseUrl: BASE, token: "tok123", ip: "203.0.113.9" });
    expect(start.url).toMatch(/^http:\/\/localhost:3100\/pay\/dev\/dev_cs_/);
    const [op] = await db.select().from(s.onlinePayments).where(eq(s.onlinePayments.id, start.onlinePaymentId));
    expect(op).toMatchObject({ status: "pending", processor: "dev", successUrl: `${BASE}/s/tok123?paid=${op.id}`, cancelUrl: `${BASE}/s/tok123?canceled=1`, payerIp: "203.0.113.9" });

    // the webhook and the return page race: only one posts
    const [a, b] = await Promise.all([
      completeOnlinePayment(db, { sessionId: op.sessionId! }, { processorPaymentId: "pi_1", cardBrand: "visa", cardLast4: "4242" }),
      completeOnlinePayment(db, { id: op.id }, { processorPaymentId: "pi_1", cardBrand: "visa", cardLast4: "4242" }),
    ]);
    expect([a.posted, b.posted].sort()).toEqual([false, true]);
    const pays = await db.select().from(s.payments).where(eq(s.payments.practiceId, P));
    expect(pays).toHaveLength(1);
    expect(pays[0]).toMatchObject({ source: "patient", method: "card", reference: "Online · Visa …4242", amountCents: 15000, guarantorId: mom.id, createdBy: null });
    const credits = await db.select().from(s.ledgerEntries).where(and(eq(s.ledgerEntries.paymentId, pays[0].id)));
    expect(credits.map((c) => [c.patientId, c.amountCents]).sort()).toEqual([[kid.id, -8000], [mom.id, -7000]].sort());
    expect(await accountBalance(db, P, mom.id)).toBe(5000);
    const [done] = await db.select().from(s.onlinePayments).where(eq(s.onlinePayments.id, op.id));
    expect(done).toMatchObject({ status: "paid", paymentId: pays[0].id, cardLast4: "4242" });
    const receipt = (await comms()).find((c) => c.purpose === "payment_receipt")!;
    expect(receipt).toMatchObject({ channel: "email", toAddress: "maria@example.com", subject: "Payment received — Smile Dental" });
    expect(receipt.body).toContain("We received your payment of $150.00 (card ending 4242)");
    // nothing left to suggest beyond the balance
    expect(await payable(db, st)).toEqual({ balanceCents: 5000, suggestedCents: 5000 });
  });

  it("dates a payment after the last closed day", async () => {
    const { db, practice, P, st } = await setup();
    await db.update(s.practices).set({ closedThrough: "2099-01-01" }).where(eq(s.practices.id, P));
    const start = await startStatementPayment(db, devProcessor(BASE), practice, st, 1000, { baseUrl: BASE, token: "tok" });
    const r = await completeOnlinePayment(db, { id: start.onlinePaymentId });
    expect(r).toMatchObject({ posted: true, receivedOn: "2099-01-02" });
  });

  it("asks the processor about a payment the patient came back from", async () => {
    const { db, practice, st } = await setup();
    const stub: Processor = {
      name: "stripe",
      mode: "test",
      createCheckout: async () => ({ ok: true, sessionId: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" }),
      checkoutStatus: async () => ({ status: "paid", processorPaymentId: "pi_9", cardBrand: "mastercard", cardLast4: "4444" }),
    };
    const start = await startStatementPayment(db, stub, practice, st, 2500, { baseUrl: BASE, token: "tok" });
    expect(start.url).toBe("https://checkout.stripe.com/c/pay/cs_test_1");
    const [op] = await db.select().from(s.onlinePayments).where(eq(s.onlinePayments.id, start.onlinePaymentId));
    expect(await syncOnlinePayment(db, stub, op, null)).toBe("paid");
    const [pay] = await db.select().from(s.payments);
    expect(pay.reference).toBe("Online · Mastercard …4444");
  });
});

describe("Stripe", () => {
  it("creates a checkout session with only the amount and practice name", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ id: "cs_test_abc", url: "https://checkout.stripe.com/c/pay/cs_test_abc" }), { status: 200 });
    }) as unknown as typeof fetch;
    const stripe = stripeProcessor("sk_test_123", fake);
    expect(stripe.mode).toBe("test");
    const r = await stripe.createCheckout({ amountCents: 15000, description: "Payment to Smile Dental", successUrl: `${BASE}/s/t?paid=7`, cancelUrl: `${BASE}/s/t?canceled=1`, reference: "7", accountId: "acct_123abc", idempotencyKey: "k1" });
    expect(r).toEqual({ ok: true, sessionId: "cs_test_abc", url: "https://checkout.stripe.com/c/pay/cs_test_abc" });
    expect(calls[0].url).toBe("https://api.stripe.com/v1/checkout/sessions");
    const h = calls[0].init.headers as Record<string, string>;
    expect(h).toMatchObject({ Authorization: "Bearer sk_test_123", "Stripe-Account": "acct_123abc", "Idempotency-Key": "k1" });
    const form = new URLSearchParams(String(calls[0].init.body));
    expect(form.get("line_items[0][price_data][unit_amount]")).toBe("15000");
    expect(form.get("line_items[0][price_data][product_data][name]")).toBe("Payment to Smile Dental");
    expect(form.get("client_reference_id")).toBe("7");
    expect(form.get("success_url")).toBe(`${BASE}/s/t?paid=7`);
    expect([...form.values()].join(" ")).not.toMatch(/Maria|Lopez|D1120/);
    expect(stripeProcessor("sk_live_x").mode).toBe("live");
  });

  it("reports Stripe's own error message", async () => {
    const fake = (async () => new Response(JSON.stringify({ error: { message: "Amount must be at least $0.50 usd" } }), { status: 400 })) as unknown as typeof fetch;
    const r = await stripeProcessor("sk_test_1", fake).createCheckout({ amountCents: 1, description: "x", successUrl: "u", cancelUrl: "c", reference: "1", idempotencyKey: "k" });
    expect(r).toEqual({ ok: false, error: "Amount must be at least $0.50 usd" });
  });

  it("reads a session's payment status and card", () => {
    expect(stripeSessionStatus({ payment_status: "paid", status: "complete", payment_intent: { id: "pi_1", latest_charge: { payment_method_details: { card: { brand: "visa", last4: "4242" } } } } })).toEqual({ status: "paid", processorPaymentId: "pi_1", cardBrand: "visa", cardLast4: "4242" });
    expect(stripeSessionStatus({ payment_status: "unpaid", status: "expired", payment_intent: null })).toMatchObject({ status: "expired" });
    expect(stripeSessionStatus({ payment_status: "unpaid", status: "open", payment_intent: "pi_2" })).toMatchObject({ status: "open", processorPaymentId: "pi_2" });
  });

  it("checks webhook signatures and refuses replays", () => {
    const body = JSON.stringify({ type: "checkout.session.completed" });
    const now = 1_800_000_000;
    const header = stripeSignatureHeader("whsec_test", body, now);
    expect(stripeSignatureValid("whsec_test", header, body, now)).toBe(true);
    expect(stripeSignatureValid("whsec_other", header, body, now)).toBe(false);
    expect(stripeSignatureValid("whsec_test", header, body + " ", now)).toBe(false);
    expect(stripeSignatureValid("whsec_test", header, body, now + 600)).toBe(false); // too old
    expect(stripeSignatureValid("whsec_test", `t=${now},v1=deadbeef,${header.split(",")[1]}`, body, now)).toBe(true); // any matching v1 (secret rotation)
    expect(stripeSignatureValid("whsec_test", null, body, now)).toBe(false);
  });
});
