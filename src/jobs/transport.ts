import { createHmac, timingSafeEqual } from "node:crypto";

/*
 * Where patient messages go. A real deployment plugs in an SMS provider and an
 * email provider here (both need a HIPAA BAA, and texting needs 10DLC
 * registration — see docs/SCOPE.md §4).
 *
 * Texting: set TWILIO_ACCOUNT_SID + TWILIO_AUTH_TOKEN and either the
 * practice's texting number (Practice settings) or TWILIO_MESSAGING_SERVICE_SID.
 * Patient replies arrive at POST /api/sms/inbound and delivery updates at
 * POST /api/sms/status (point the number's webhooks there).
 *
 * Email: set SMTP_URL (or SMTP_HOST etc., see smtpConfig) and the practice's
 * From address (Practice settings → Email, or EMAIL_FROM). Bounces and spam
 * complaints arrive at POST /api/email/events (EMAIL_WEBHOOK_SECRET).
 *
 * Until a provider is configured:
 * - development / tests: the dev outbox. Nothing leaves the machine; the
 *   message is stored and shown as "dev outbox".
 * - production: messages fail with a clear error instead of pretending to send.
 */

export type OutgoingMessage =
  | { channel: "sms"; to: string; body: string; from?: string | null }
  | {
      channel: "email";
      to: string;
      subject: string;
      /** plain text; deliver() renders the HTML version */
      body: string;
      html?: string;
      from?: string | null;
      replyTo?: string | null;
      messageId?: string;
      headers?: Record<string, string>;
    };

export type SendResult =
  | { ok: true; transport: string; externalId?: string }
  | { ok: false; transport: string; error: string; optedOut?: boolean; /** the address doesn't exist / the server refused it for good */ bounced?: boolean };

export interface Transport {
  name: string;
  /** The provider answers STOP / START / HELP itself (so we only record them). */
  handlesKeywordReplies?: boolean;
  send(msg: OutgoingMessage): Promise<SendResult>;
}

const devOutbox: Transport = {
  name: "dev-outbox",
  async send() {
    return { ok: true, transport: "dev-outbox" };
  },
};

const notConfigured: Transport = {
  name: "none",
  async send(msg) {
    return { ok: false, transport: "none", error: `No ${msg.channel === "sms" ? "text message" : "email"} provider is set up for this practice` };
  },
};

type TwilioConfig = { accountSid: string; authToken: string; messagingServiceSid?: string; from?: string; statusCallback?: string };

export function twilioConfig(env: Record<string, string | undefined> = process.env): TwilioConfig | null {
  const accountSid = env.TWILIO_ACCOUNT_SID;
  const authToken = env.TWILIO_AUTH_TOKEN;
  if (!accountSid || !authToken) return null;
  const base = env.TOOTHFAIRY_PUBLIC_URL?.replace(/\/$/, "");
  return {
    accountSid,
    authToken,
    messagingServiceSid: env.TWILIO_MESSAGING_SERVICE_SID || undefined,
    from: env.TWILIO_FROM || undefined,
    statusCallback: base ? `${base}/api/sms/status` : undefined,
  };
}

/** Twilio's REST API. `fetchImpl` is for tests. */
export function twilioTransport(cfg: TwilioConfig, fetchImpl: typeof fetch = fetch): Transport {
  return {
    name: "twilio",
    handlesKeywordReplies: true, // Twilio's Advanced Opt-Out answers STOP/START/HELP and blocks texts to opted-out numbers
    async send(msg) {
      if (msg.channel !== "sms") return { ok: false, transport: "twilio", error: "Twilio only sends texts" };
      const form = new URLSearchParams({ To: msg.to, Body: msg.body });
      if (cfg.messagingServiceSid) form.set("MessagingServiceSid", cfg.messagingServiceSid);
      else if (msg.from || cfg.from) form.set("From", (msg.from || cfg.from)!);
      else return { ok: false, transport: "twilio", error: "Set the practice's texting number in Practice settings" };
      if (cfg.statusCallback) form.set("StatusCallback", cfg.statusCallback);
      try {
        const res = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(cfg.accountSid)}/Messages.json`, {
          method: "POST",
          headers: { Authorization: "Basic " + Buffer.from(`${cfg.accountSid}:${cfg.authToken}`).toString("base64"), "Content-Type": "application/x-www-form-urlencoded" },
          body: form,
        });
        const data = (await res.json().catch(() => ({}))) as { sid?: string; code?: number; message?: string };
        if (res.ok && data.sid) return { ok: true, transport: "twilio", externalId: data.sid };
        // 21610: the recipient replied STOP; 21614: not a mobile number
        return { ok: false, transport: "twilio", error: data.message ? `${data.message}${data.code ? ` (${data.code})` : ""}` : `Twilio error ${res.status}`, optedOut: data.code === 21610 };
      } catch (e) {
        return { ok: false, transport: "twilio", error: `Couldn't reach Twilio: ${e instanceof Error ? e.message : String(e)}` };
      }
    },
  };
}

export type SmtpConfig = { url?: string; host?: string; port: number; secure: boolean; user?: string; pass?: string; from?: string };

/** SMTP_URL (smtps://user:pass@host:465) or SMTP_HOST [+ SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_SECURE]. EMAIL_FROM is the fallback From address. */
export function smtpConfig(env: Record<string, string | undefined> = process.env): SmtpConfig | null {
  const from = env.EMAIL_FROM || undefined;
  if (env.SMTP_URL) {
    const u = new URL(env.SMTP_URL);
    return { url: env.SMTP_URL, host: u.hostname, port: Number(u.port) || (u.protocol === "smtps:" ? 465 : 587), secure: u.protocol === "smtps:", from };
  }
  if (!env.SMTP_HOST) return null;
  const port = Number(env.SMTP_PORT) || 587;
  return { host: env.SMTP_HOST, port, secure: env.SMTP_SECURE ? env.SMTP_SECURE === "true" : port === 465, user: env.SMTP_USER || undefined, pass: env.SMTP_PASS || undefined, from };
}

type MailSender = { sendMail(m: Record<string, unknown>): Promise<{ messageId?: string; response?: string; rejected?: unknown[] }> };

let pooled: { key: string; sender: MailSender } | null = null;
async function smtpSender(cfg: SmtpConfig): Promise<MailSender> {
  const key = JSON.stringify(cfg);
  if (pooled?.key === key) return pooled.sender;
  const nodemailer = (await import("nodemailer")).default;
  const sender = cfg.url
    ? nodemailer.createTransport(cfg.url)
    : nodemailer.createTransport({ host: cfg.host, port: cfg.port, secure: cfg.secure, auth: cfg.user ? { user: cfg.user, pass: cfg.pass ?? "" } : undefined, pool: true, maxConnections: 3 });
  pooled = { key, sender: sender as unknown as MailSender };
  return pooled.sender;
}

/** SMTP: works with any provider (Amazon SES, Google Workspace, Microsoft 365, Paubox…). `sender` is for tests. */
export function smtpTransport(cfg: SmtpConfig, sender?: MailSender): Transport {
  return {
    name: "smtp",
    async send(msg) {
      if (msg.channel !== "email") return { ok: false, transport: "smtp", error: "SMTP only sends email" };
      const from = msg.from || cfg.from;
      if (!from) return { ok: false, transport: "smtp", error: "Set the practice's From address in Practice settings → Email" };
      try {
        const s = sender ?? (await smtpSender(cfg));
        const info = await s.sendMail({ from, to: msg.to, replyTo: msg.replyTo || undefined, subject: msg.subject, text: msg.body, html: msg.html, messageId: msg.messageId, headers: msg.headers });
        if (info.rejected?.length) return { ok: false, transport: "smtp", error: `The mail server refused ${msg.to}`, bounced: true };
        return { ok: true, transport: "smtp", externalId: info.messageId ?? msg.messageId };
      } catch (e) {
        const err = e as { responseCode?: number; response?: string; code?: string; command?: string; message?: string };
        const code = err.responseCode;
        // 5xx at RCPT TO: no such mailbox / domain — a hard bounce. 4xx and connection problems are worth retrying later.
        const bounced = !!code && code >= 550 && code <= 553 && (err.command === "RCPT TO" || /recipient|mailbox|no such user|address rejected/i.test(`${err.response ?? ""} ${err.message ?? ""}`));
        const why = err.response?.replace(/\s+/g, " ").trim() || err.message || String(e);
        return { ok: false, transport: "smtp", error: code ? `Mail server said: ${why}` : `Couldn't reach the mail server: ${why}`, bounced };
      }
    },
  };
}

export function getTransport(channel: "sms" | "email" = "sms"): Transport {
  if (channel === "sms") {
    const cfg = twilioConfig();
    if (cfg) return twilioTransport(cfg);
  } else {
    const cfg = smtpConfig();
    if (cfg) return smtpTransport(cfg);
  }
  return process.env.NODE_ENV === "production" ? notConfigured : devOutbox;
}

/** True when messages are only being stored locally, so screens can say so. */
export function isDevOutbox(channel: "sms" | "email" = "sms") {
  return getTransport(channel).name === "dev-outbox";
}

/**
 * Twilio's webhook signature: HMAC-SHA1 over the full URL followed by every
 * POST parameter (sorted by name) as name+value, base64.
 */
export function providerSignature(authToken: string, url: string, params: [string, string][]) {
  const sorted = [...params].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return createHmac("sha1", authToken).update(url + sorted.map(([k, v]) => k + v).join("")).digest("base64");
}

export function signatureValid(authToken: string, url: string, params: [string, string][], got: string | null) {
  if (!got) return false;
  const want = Buffer.from(providerSignature(authToken, url, params));
  const have = Buffer.from(got);
  return want.length === have.length && timingSafeEqual(want, have);
}
