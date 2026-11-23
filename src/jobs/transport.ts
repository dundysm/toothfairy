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
 * Until a provider is configured:
 * - development / tests: the dev outbox. Nothing leaves the machine; the
 *   message is stored and shown as "dev outbox".
 * - production: messages fail with a clear error instead of pretending to send.
 */

export type OutgoingMessage =
  | { channel: "sms"; to: string; body: string; from?: string | null }
  | { channel: "email"; to: string; subject: string; body: string };

export type SendResult = { ok: true; transport: string; externalId?: string } | { ok: false; transport: string; error: string; optedOut?: boolean };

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

export function getTransport(channel: "sms" | "email" = "sms"): Transport {
  if (channel === "sms") {
    const cfg = twilioConfig();
    if (cfg) return twilioTransport(cfg);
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
