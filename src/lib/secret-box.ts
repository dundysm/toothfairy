import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/*
 * Encrypting small secrets kept in the database (authenticator-app keys), so
 * a copy of the database alone doesn't give them away. AES-256-GCM with a key
 * from TOOTHFAIRY_SECRET_KEY (any long random string; it's hashed to 32
 * bytes). Development falls back to a fixed key; production refuses to run
 * without one. Changing the key makes existing secrets unreadable: users
 * would set up two-step sign-in again.
 */

const DEV_KEY = "toothfairy-development-only-key";

export class SecretKeyMissing extends Error {}

function key(env: NodeJS.ProcessEnv = process.env) {
  const k = env.TOOTHFAIRY_SECRET_KEY?.trim();
  if (k) {
    if (k.length < 16) throw new SecretKeyMissing("TOOTHFAIRY_SECRET_KEY is too short — use at least 32 random characters");
    return createHash("sha256").update(k).digest();
  }
  if (env.NODE_ENV === "production") throw new SecretKeyMissing("Set TOOTHFAIRY_SECRET_KEY on the server to use two-step sign-in");
  return createHash("sha256").update(DEV_KEY).digest();
}

export function seal(plain: string, env?: NodeJS.ProcessEnv) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(env), iv);
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `v1:${Buffer.concat([iv, c.getAuthTag(), body]).toString("base64")}`;
}

export function open(sealed: string, env?: NodeJS.ProcessEnv) {
  if (!sealed.startsWith("v1:")) throw new Error("Unknown secret format");
  const raw = Buffer.from(sealed.slice(3), "base64");
  const d = createDecipheriv("aes-256-gcm", key(env), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
}
