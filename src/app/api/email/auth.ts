import { timingSafeEqual } from "node:crypto";

function same(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** "Bearer <secret>", or basic auth whose password is the secret. */
export function webhookAuthorized(header: string | null, secret: string) {
  if (!header) return false;
  const [scheme, value = ""] = header.split(" ", 2);
  if (/^bearer$/i.test(scheme)) return same(value.trim(), secret);
  if (/^basic$/i.test(scheme)) {
    const decoded = Buffer.from(value.trim(), "base64").toString("utf8");
    return same(decoded.slice(decoded.indexOf(":") + 1), secret);
  }
  return false;
}
