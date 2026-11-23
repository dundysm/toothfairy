import net from "node:net";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterEach, describe, expect, it } from "vitest";
import * as schema from "../db/schema";
import { findSuppression, listSuppressions, parseEmailEvents, recordEmailEvent, suppress, unsubscribeByToken, unsubscribeInfo, unsuppress } from "../db/email";
import { emailStatement, statementByToken, statementSessionMatches, verifyStatementBirthDate } from "../db/estatements";
import { webhookAuthorized } from "../app/api/email/auth";
import { deliver } from "./deliver";
import { smtpConfig } from "./transport";

const s = schema;

async function setup() {
  const db = drizzle(new PGlite(), { schema });
  await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  const [practice] = await db
    .insert(s.practices)
    .values({ name: "Smile Dental", timezone: "America/New_York", phone: "(919) 555-0100", emailFromAddress: "hello@smile.test", emailReplyTo: "front@smile.test" })
    .returning();
  const P = practice.id;
  const [mom, kid, other] = await db
    .insert(s.patients)
    .values([
      { practiceId: P, chartNo: "1", firstName: "Maria", lastName: "Lopez", email: "Maria.Lopez@Example.com", birthDate: "1985-03-14", statementByEmail: true },
      { practiceId: P, chartNo: "2", firstName: "Leo", lastName: "Lopez", email: "maria.lopez@example.com" }, // the kid's chart has mom's address
      { practiceId: P, chartNo: "3", firstName: "Sam", lastName: "Park", email: "nobody@example.com" },
    ])
    .returning();
  await db.update(s.patients).set({ guarantorId: mom.id }).where(eq(s.patients.id, mom.id));
  await db.update(s.patients).set({ guarantorId: mom.id }).where(eq(s.patients.id, kid.id));
  const patient = async (id: number) => (await db.select().from(s.patients).where(eq(s.patients.id, id)))[0];
  const comm = async (id: number) => (await db.select().from(s.communications).where(eq(s.communications.id, id)))[0];
  return { db, practice, P, mom, kid, other, patient, comm };
}

/** A tiny SMTP server: accepts mail, refuses any recipient starting with "nobody@". */
async function smtpSink() {
  const messages: { from: string; to: string[]; data: string }[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((sock) => {
    sockets.add(sock);
    sock.on("close", () => sockets.delete(sock));
    let buf = "";
    let inData = false;
    let cur = { from: "", to: [] as string[], data: "" };
    sock.write("220 sink ESMTP\r\n");
    sock.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      for (;;) {
        if (inData) {
          const end = buf.indexOf("\r\n.\r\n");
          if (end < 0) return;
          cur.data = buf.slice(0, end);
          buf = buf.slice(end + 5);
          inData = false;
          messages.push(cur);
          cur = { from: "", to: [], data: "" };
          sock.write("250 2.0.0 queued\r\n");
          continue;
        }
        const nl = buf.indexOf("\r\n");
        if (nl < 0) return;
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === "EHLO" || cmd === "HELO") sock.write("250-sink\r\n250 8BITMIME\r\n");
        else if (cmd === "MAIL") {
          cur.from = line;
          sock.write("250 2.1.0 ok\r\n");
        } else if (cmd === "RCPT") {
          if (/nobody@/i.test(line)) sock.write("550 5.1.1 <nobody@example.com>: Recipient address rejected: User unknown\r\n");
          else {
            cur.to.push(line);
            sock.write("250 2.1.5 ok\r\n");
          }
        } else if (cmd === "DATA") {
          inData = true;
          sock.write("354 go ahead\r\n");
        } else if (cmd === "RSET") {
          cur = { from: "", to: [], data: "" };
          sock.write("250 ok\r\n");
        } else if (cmd === "QUIT") sock.end("221 bye\r\n");
        else sock.write("250 ok\r\n");
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as net.AddressInfo).port;
  return {
    port,
    messages,
    close: () => new Promise<void>((r) => { for (const so of sockets) so.destroy(); server.close(() => r()); }),
  };
}

const unfold = (raw: string) => raw.replace(/\r\n[ \t]+/g, " ");
const decodeQP = (raw: string) => raw.replace(/=\r\n/g, "").replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));

const ENV_KEYS = ["SMTP_URL", "SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "SMTP_SECURE", "EMAIL_FROM"] as const;
afterEach(() => {
  for (const k of ENV_KEYS) delete process.env[k];
});

describe("email sending", () => {
  it("reads SMTP settings from the environment", () => {
    expect(smtpConfig({})).toBeNull();
    expect(smtpConfig({ SMTP_URL: "smtps://u:p@email-smtp.us-east-1.amazonaws.com", EMAIL_FROM: "a@b.co" })).toMatchObject({ host: "email-smtp.us-east-1.amazonaws.com", port: 465, secure: true, from: "a@b.co" });
    expect(smtpConfig({ SMTP_HOST: "smtp.office365.com", SMTP_USER: "u", SMTP_PASS: "p" })).toMatchObject({ host: "smtp.office365.com", port: 587, secure: false, user: "u" });
    expect(smtpConfig({ SMTP_HOST: "h", SMTP_PORT: "465" })).toMatchObject({ port: 465, secure: true });
  });

  it("sends a branded email over SMTP with one-click unsubscribe, and the link unsubscribes the whole address", async () => {
    const sink = await smtpSink();
    try {
      process.env.SMTP_HOST = "127.0.0.1";
      process.env.SMTP_PORT = String(sink.port);
      const { db, P, mom, kid, patient, comm } = await setup();
      const r = await deliver(db, { practiceId: P, patientId: mom.id, purpose: "manual" }, { channel: "email", to: "Maria.Lopez@Example.com", subject: "Your visit", body: "Hi Maria,\n\nPlease confirm here: http://localhost:3100/c/tok123\n\nThanks" });
      expect(r).toMatchObject({ ok: true });
      expect(sink.messages).toHaveLength(1);
      const raw = unfold(sink.messages[0].data);
      expect(raw).toContain("From: Smile Dental <hello@smile.test>");
      expect(raw).toContain("Reply-To: front@smile.test");
      expect(raw).toContain("Subject: Your visit");
      expect(raw).toMatch(/List-Unsubscribe: <http:\/\/localhost:3100\/api\/email\/unsubscribe\/[A-Za-z0-9_-]+>/);
      expect(raw).toContain("List-Unsubscribe-Post: List-Unsubscribe=One-Click");
      expect(raw).toContain("multipart/alternative");
      const body = decodeQP(sink.messages[0].data);
      expect(body).toContain("Confirm my visit");
      expect(body).toContain("You're getting this because you're a patient of Smile Dental.");
      const row = await comm(r.id);
      expect(row).toMatchObject({ status: "sent", transport: "smtp", channel: "email", body: "Hi Maria,\n\nPlease confirm here: http://localhost:3100/c/tok123\n\nThanks" });
      expect(row.externalId).toMatch(new RegExp(`^<tf\\.${r.id}\\.[0-9a-f]{12}@smile\\.test>$`));
      expect(raw).toContain(`Message-ID: ${row.externalId}`);

      // the unsubscribe link
      const token = raw.match(/\/api\/email\/unsubscribe\/([A-Za-z0-9_-]+)>/)![1];
      expect(await unsubscribeInfo(db, token)).toEqual({ practice: "Smile Dental", phone: "(919) 555-0100", masked: "M******@Example.com", done: false });
      expect(await unsubscribeInfo(db, "not-a-real-token-at-all")).toBeNull();
      await unsubscribeByToken(db, token);
      await unsubscribeByToken(db, token); // mail apps retry: still one row
      const blocked = await listSuppressions(db, P);
      expect(blocked).toHaveLength(1);
      expect(blocked[0]).toMatchObject({ email: "maria.lopez@example.com", reason: "unsubscribe" });
      // everyone using the address: email turned off
      expect((await patient(mom.id)).emailOk).toBe(false);
      expect((await patient(kid.id)).emailOk).toBe(false);
      // nothing more goes to it, however the address is typed
      const again = await deliver(db, { practiceId: P, patientId: kid.id, purpose: "manual" }, { channel: "email", to: " MARIA.lopez@example.com", subject: "x", body: "y" });
      expect(again.ok).toBe(false);
      expect(again.error).toMatch(/unsubscribed on .* Nothing can be emailed to it/);
      expect(sink.messages).toHaveLength(1);
      // staff remove the block (the patient asked): email OK comes back
      await unsuppress(db, P, blocked[0].id, null);
      expect((await patient(mom.id)).emailOk).toBe(true);
      expect((await patient(kid.id)).emailOk).toBe(true);
    } finally {
      await sink.close();
    }
  });

  it("blocks an address the mail server refuses outright", async () => {
    const sink = await smtpSink();
    try {
      process.env.SMTP_HOST = "127.0.0.1";
      process.env.SMTP_PORT = String(sink.port);
      const { db, P, other, patient, comm } = await setup();
      const r = await deliver(db, { practiceId: P, patientId: other.id, purpose: "manual" }, { channel: "email", to: "nobody@example.com", subject: "x", body: "y" });
      expect(r.ok).toBe(false);
      expect(r.error).toMatch(/User unknown/);
      expect((await comm(r.id)).status).toBe("failed");
      expect(await findSuppression(db, P, "Nobody@example.com")).toMatchObject({ reason: "bounce", communicationId: r.id });
      expect((await patient(other.id)).emailOk).toBe(false);
    } finally {
      await sink.close();
    }
  });

  it("fails clearly without a From address", async () => {
    process.env.SMTP_HOST = "127.0.0.1";
    process.env.SMTP_PORT = "1";
    const { db, P, mom } = await setup();
    await db.update(s.practices).set({ emailFromAddress: null }).where(eq(s.practices.id, P));
    const r = await deliver(db, { practiceId: P, patientId: mom.id, purpose: "manual" }, { channel: "email", to: "maria.lopez@example.com", subject: "x", body: "y" });
    expect(r).toMatchObject({ ok: false, error: "Set the practice's From address in Practice settings → Email" });
  });
});

describe("email provider events", () => {
  it("records deliveries, bounces and complaints", async () => {
    const { db, P, mom, other, patient, comm } = await setup();
    const sent = await deliver(db, { practiceId: P, patientId: mom.id, purpose: "manual" }, { channel: "email", to: "maria.lopez@example.com", subject: "x", body: "y" });
    const row = await comm(sent.id);
    expect(row.transport).toBe("dev-outbox");
    const bare = row.externalId!.slice(1, -1); // providers often drop the angle brackets

    expect(await recordEmailEvent(db, { type: "delivered", email: "maria.lopez@example.com", messageId: bare })).toMatchObject({ matched: true });
    expect((await comm(sent.id)).status).toBe("delivered");
    // a soft bounce (mailbox full): marked, not blocked
    await recordEmailEvent(db, { type: "bounce", email: "maria.lopez@example.com", messageId: row.externalId, permanent: false, detail: "Mailbox full" });
    expect((await comm(sent.id)).error).toBe("Bounced: Mailbox full");
    expect(await findSuppression(db, P, "maria.lopez@example.com")).toBeNull();
    // a spam complaint: blocked
    await recordEmailEvent(db, { type: "complaint", email: "Maria.Lopez@example.com", messageId: bare });
    expect(await findSuppression(db, P, "maria.lopez@example.com")).toMatchObject({ reason: "complaint" });
    expect((await patient(mom.id)).emailOk).toBe(false);

    // no message id: matched by address
    await deliver(db, { practiceId: P, patientId: other.id, purpose: "manual" }, { channel: "email", to: "sam@example.com", subject: "x", body: "y" });
    expect(await recordEmailEvent(db, { type: "bounce", email: "SAM@example.com", permanent: true })).toMatchObject({ matched: true, suppressed: true });
    expect(await recordEmailEvent(db, { type: "bounce", email: "stranger@example.com" })).toEqual({ matched: false });
  });

  it("a complaint outranks an earlier unsubscribe", async () => {
    const { db, P } = await setup();
    await suppress(db, P, "a@b.co", "unsubscribe");
    await suppress(db, P, "a@b.co", "complaint");
    expect(await findSuppression(db, P, "a@b.co")).toMatchObject({ reason: "complaint" });
    await suppress(db, P, "a@b.co", "bounce");
    expect(await findSuppression(db, P, "a@b.co")).toMatchObject({ reason: "complaint" });
  });

  it("reads the plain format and Amazon SES notifications", () => {
    expect(parseEmailEvents({ type: "bounce", email: "a@b.co", messageId: "<m1>", permanent: true, detail: "550 no" })).toEqual([{ type: "bounce", email: "a@b.co", messageId: "<m1>", permanent: true, detail: "550 no" }]);
    expect(parseEmailEvents([{ type: "nope", email: "a@b.co" }, { type: "complaint", email: "c@d.co" }])).toEqual([{ type: "complaint", email: "c@d.co", messageId: null, permanent: undefined, detail: null }]);
    const ses = {
      notificationType: "Bounce",
      mail: { messageId: "0100-ses-id", commonHeaders: { messageId: "<tf.9.abc@smile.test>" } },
      bounce: { bounceType: "Permanent", bouncedRecipients: [{ emailAddress: "x@y.co", diagnosticCode: "smtp; 550 5.1.1 user unknown" }] },
    };
    const sns = { Type: "Notification", Message: JSON.stringify(ses) };
    expect(parseEmailEvents(sns)).toEqual([{ type: "bounce", email: "x@y.co", messageId: "<tf.9.abc@smile.test>", permanent: true, detail: "smtp; 550 5.1.1 user unknown" }]);
    expect(parseEmailEvents({ Type: "Notification", Message: JSON.stringify({ eventType: "Complaint", mail: { messageId: "m" }, complaint: { complainedRecipients: [{ emailAddress: "z@y.co" }], complaintFeedbackType: "abuse" } }) })).toEqual([
      { type: "complaint", email: "z@y.co", messageId: "m", detail: "abuse" },
    ]);
    expect(parseEmailEvents("garbage")).toEqual([]);
  });

  it("checks the webhook secret as a bearer token or basic-auth password", () => {
    expect(webhookAuthorized("Bearer s3cret", "s3cret")).toBe(true);
    expect(webhookAuthorized("Bearer nope", "s3cret")).toBe(false);
    expect(webhookAuthorized("Basic " + Buffer.from("hooks:s3cret").toString("base64"), "s3cret")).toBe(true);
    expect(webhookAuthorized("Basic " + Buffer.from("hooks:wrong").toString("base64"), "s3cret")).toBe(false);
    expect(webhookAuthorized(null, "s3cret")).toBe(false);
  });
});

describe("emailed statements", () => {
  async function withStatement() {
    const t = await setup();
    const [st] = await t.db
      .insert(s.statements)
      .values({
        practiceId: t.P,
        guarantorId: t.mom.id,
        statementDate: "2026-11-23",
        dueDate: "2026-12-14",
        periodStart: "2026-10-23",
        previousBalanceCents: 0,
        balanceCents: 12500,
        pendingInsuranceCents: 0,
        amountDueCents: 12500,
        aging: { current: 12500, d31_60: 0, d61_90: 0, over90: 0 },
        lines: [{ postedOn: "2026-11-02", patient: "Leo", description: "D1120 Prophylaxis - child", amountCents: 12500 }],
      })
      .returning();
    return { ...t, st };
  }

  it("emails a link with no amounts, and the statement opens only with the account holder's birth date", async () => {
    const { db, practice, st, comm } = await withStatement();
    const r = await emailStatement(db, practice, st.id, { userId: null });
    expect(r.ok).toBe(true);
    const msg = await comm((r as { communicationId: number }).communicationId);
    expect(msg).toMatchObject({ purpose: "statement", subject: "Your statement from Smile Dental", toAddress: "Maria.Lopez@Example.com" });
    expect(msg.body).not.toMatch(/\$|125/); // no balance in the email itself
    const token = msg.body!.match(/\/s\/([A-Za-z0-9_-]+)/)![1];

    const found = await statementByToken(db, token);
    expect(found).toMatchObject({ expired: false, locked: false, statement: { method: "email", emailedTo: "Maria.Lopez@Example.com", viewedAt: null } });
    await expect(verifyStatementBirthDate(db, token, "1985-03-15")).rejects.toThrow("4 tries left");
    const ok = await verifyStatementBirthDate(db, token, "1985-03-14");
    const after = (await statementByToken(db, token))!;
    expect(after.statement.viewedAt).not.toBeNull();
    expect(after.statement.viewAttempts).toBe(0);
    expect(statementSessionMatches(after.statement, ok.secret)).toBe(true);
    expect(statementSessionMatches(after.statement, "guess")).toBe(false);
  });

  it("locks after five wrong birth dates, and expired links don't open", async () => {
    const { db, practice, st, comm } = await withStatement();
    const r = await emailStatement(db, practice, st.id, { userId: null });
    const token = (await comm((r as { communicationId: number }).communicationId)).body!.match(/\/s\/([A-Za-z0-9_-]+)/)![1];
    for (let i = 0; i < 4; i++) await expect(verifyStatementBirthDate(db, token, "2000-01-01")).rejects.toThrow("left");
    await expect(verifyStatementBirthDate(db, token, "2000-01-01")).rejects.toThrow("Too many tries");
    await expect(verifyStatementBirthDate(db, token, "1985-03-14")).rejects.toThrow("Too many tries");

    const r2 = await emailStatement(db, practice, st.id, { userId: null }); // a fresh link resets it
    const token2 = (await comm((r2 as { communicationId: number }).communicationId)).body!.match(/\/s\/([A-Za-z0-9_-]+)/)![1];
    expect(await statementByToken(db, token)).toBeNull(); // the old link is replaced
    await db.update(s.statements).set({ viewExpiresAt: new Date(Date.now() - 1000) }).where(eq(s.statements.id, st.id));
    await expect(verifyStatementBirthDate(db, token2, "1985-03-14")).rejects.toThrow("expired");
  });

  it("won't email an account whose address is blocked", async () => {
    const { db, practice, P, st } = await withStatement();
    await suppress(db, P, "maria.lopez@example.com", "bounce", { detail: "550" });
    const r = await emailStatement(db, practice, st.id, { userId: null });
    expect(r).toEqual({ ok: false, error: "Can't email Maria Lopez's statement: email bounced" });
    const [row] = await db.select().from(s.statements).where(eq(s.statements.id, st.id));
    expect(row).toMatchObject({ method: "print", viewTokenHash: null });
  });
});
