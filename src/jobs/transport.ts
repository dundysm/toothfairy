/*
 * Where patient messages go. A real deployment plugs in an SMS provider and an
 * email provider here (both need a HIPAA BAA, and texting needs 10DLC
 * registration — see docs/SCOPE.md §4).
 *
 * Until one is configured:
 * - development / tests: the dev outbox. Nothing leaves the machine; the
 *   message is stored and shown on the Reminders screen as "dev outbox".
 * - production: messages fail with a clear error instead of pretending to send.
 */

export type OutgoingMessage =
  | { channel: "sms"; to: string; body: string }
  | { channel: "email"; to: string; subject: string; body: string };

export type SendResult = { ok: true; transport: string } | { ok: false; transport: string; error: string };

export interface Transport {
  name: string;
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

export function getTransport(): Transport {
  return process.env.NODE_ENV === "production" ? notConfigured : devOutbox;
}

/** True when messages are only being stored locally, so screens can say so. */
export function isDevOutbox() {
  return getTransport().name === "dev-outbox";
}
