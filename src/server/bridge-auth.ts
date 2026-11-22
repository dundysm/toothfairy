import "server-only";
import { createHash } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { getDb, schema as s } from "@/db";

/** Resolve an imaging-bridge agent from its Bearer token. */
export async function bridgeDevice(req: Request) {
  const m = /^Bearer\s+(tfb_[A-Za-z0-9_-]{20,})$/.exec(req.headers.get("authorization") ?? "");
  if (!m) return null;
  const db = await getDb();
  const hash = createHash("sha256").update(m[1]).digest("hex");
  const [row] = await db
    .select({ device: s.bridgeDevices, practice: s.practices })
    .from(s.bridgeDevices)
    .innerJoin(s.practices, eq(s.practices.id, s.bridgeDevices.practiceId))
    .where(and(eq(s.bridgeDevices.tokenHash, hash), isNull(s.bridgeDevices.revokedAt)));
  if (!row) return null;
  await db.update(s.bridgeDevices).set({ lastSeenAt: new Date() }).where(eq(s.bridgeDevices.id, row.device.id));
  return { db, ...row };
}
