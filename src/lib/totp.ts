import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/*
 * Two-step sign-in with an authenticator app (Google Authenticator,
 * Microsoft Authenticator, 1Password, Authy...): TOTP, RFC 6238 — HMAC-SHA1,
 * 30-second steps, 6 digits, the way every authenticator app does it by
 * default. Plus one-time recovery codes for a lost phone.
 */

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const STEP_SECONDS = 30;
const DIGITS = 6;

export function base32Encode(buf: Buffer) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string) {
  const clean = s.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new Error("Not a base32 secret");
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A new shared secret: 20 random bytes, base32 (what the QR code carries). */
export const newSecret = () => base32Encode(randomBytes(20));

export function hotp(secret: Buffer, counter: number, digits = DIGITS) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac("sha1", secret).update(msg).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const bin = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(bin % 10 ** digits).padStart(digits, "0");
}

export const stepAt = (ms: number) => Math.floor(ms / 1000 / STEP_SECONDS);

export function totp(secretB32: string, ms = Date.now()) {
  return hotp(base32Decode(secretB32), stepAt(ms));
}

/**
 * Check a 6-digit code, allowing one step either side for clock drift.
 * Returns the time step it matched (store it: a code can't be used twice), or null.
 */
export function verifyTotp(secretB32: string, code: string, ms = Date.now(), lastStep: number | null = null): number | null {
  const digits = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(digits)) return null;
  const key = base32Decode(secretB32);
  const now = stepAt(ms);
  for (const step of [now, now - 1, now + 1]) {
    if (lastStep != null && step <= lastStep) continue;
    const want = Buffer.from(hotp(key, step));
    if (timingSafeEqual(want, Buffer.from(digits))) return step;
  }
  return null;
}

/** What the QR code holds: otpauth://totp/Issuer:account?secret=...&issuer=Issuer */
export function otpauthUri(secretB32: string, account: string, issuer: string) {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const q = new URLSearchParams({ secret: secretB32, issuer, algorithm: "SHA1", digits: String(DIGITS), period: String(STEP_SECONDS) });
  return `otpauth://totp/${label}?${q.toString()}`;
}

/** Recovery codes: "xxxx-xxxx" from an alphabet without look-alikes. */
const RECOVERY_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
export const RECOVERY_COUNT = 10;

export function newRecoveryCodes(n = RECOVERY_COUNT) {
  return Array.from({ length: n }, () => {
    const b = randomBytes(8);
    const chars = [...b].map((x) => RECOVERY_ALPHABET[x % RECOVERY_ALPHABET.length]).join("");
    return `${chars.slice(0, 4)}-${chars.slice(4)}`;
  });
}

export const normalizeRecovery = (code: string) => code.toLowerCase().replace(/[^a-z0-9]/g, "");
export const hashRecovery = (code: string) => createHash("sha256").update(normalizeRecovery(code)).digest("hex");
export const looksLikeRecovery = (code: string) => normalizeRecovery(code).length === 8;
