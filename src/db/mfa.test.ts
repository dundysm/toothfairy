import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { describe, expect, it } from "vitest";
import * as schema from "./schema";
import { answerChallenge, beginEnroll, checkCode, confirmEnroll, createChallenge, disableMfa, newRecovery } from "./mfa";
import { base32Decode, base32Encode, hotp, otpauthUri, STEP_SECONDS, totp, verifyTotp } from "../lib/totp";
import { open, seal } from "../lib/secret-box";

const s = schema;

describe("TOTP", () => {
  it("matches the RFC 6238 test vectors (SHA-1)", () => {
    const key = Buffer.from("12345678901234567890");
    // RFC 6238 appendix B, 8 digits; the last 6 are what a 6-digit app shows
    expect(hotp(key, Math.floor(59 / 30), 8)).toBe("94287082");
    expect(hotp(key, Math.floor(1111111109 / 30), 8)).toBe("07081804");
    expect(hotp(key, Math.floor(20000000000 / 30), 8)).toBe("65353130");
    expect(base32Decode(base32Encode(key)).toString()).toBe("12345678901234567890");
  });

  it("accepts the current code and one step of drift, never a used step", () => {
    const secret = base32Encode(Buffer.from("12345678901234567890"));
    const t = 1_800_000_000_000;
    const code = totp(secret, t);
    const step = verifyTotp(secret, code, t);
    expect(step).toBe(Math.floor(t / 1000 / STEP_SECONDS));
    expect(verifyTotp(secret, code, t + STEP_SECONDS * 1000)).toBe(step); // phone a step behind
    expect(verifyTotp(secret, code, t + 3 * STEP_SECONDS * 1000)).toBeNull();
    expect(verifyTotp(secret, code, t, step)).toBeNull(); // replay
    expect(verifyTotp(secret, "12345", t)).toBeNull();
  });

  it("builds the otpauth link authenticator apps read", () => {
    expect(otpauthUri("JBSWY3DPEHPK3PXP", "ann@smile.test", "Smile Dental")).toBe("otpauth://totp/Smile%20Dental%3Aann%40smile.test?secret=JBSWY3DPEHPK3PXP&issuer=Smile+Dental&algorithm=SHA1&digits=6&period=30");
  });

  it("encrypts secrets at rest; production needs a key", () => {
    const sealed = seal("JBSWY3DPEHPK3PXP");
    expect(sealed).toMatch(/^v1:/);
    expect(sealed).not.toContain("JBSWY3DPEHPK3PXP");
    expect(open(sealed)).toBe("JBSWY3DPEHPK3PXP");
    expect(() => seal("x", { NODE_ENV: "production" })).toThrow(/TOOTHFAIRY_SECRET_KEY/);
    const prod = { NODE_ENV: "production" as const, TOOTHFAIRY_SECRET_KEY: "a-long-random-production-key-1234567890" };
    expect(open(seal("x", prod), prod)).toBe("x");
    expect(() => open(seal("x", prod))).toThrow(); // wrong key
  });
});

async function setup() {
  const db = drizzle(new PGlite(), { schema });
  await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  const [practice] = await db.insert(s.practices).values({ name: "Smile Dental" }).returning();
  const [user] = await db.insert(s.users).values({ practiceId: practice.id, email: "ann@smile.test", name: "Ann", role: "front_desk", passwordHash: "x" }).returning();
  const reload = async () => (await db.select().from(s.users).where(eq(s.users.id, user.id)))[0];
  return { db, user, reload };
}

describe("two-step sign-in", () => {
  const T = 1_800_000_000_000;

  it("turns on after the first good code and gives recovery codes", async () => {
    const { db, user, reload } = await setup();
    const secret = await beginEnroll(db, user.id);
    expect((await reload()).mfaPendingSecret).not.toContain(secret);
    await expect(confirmEnroll(db, user.id, "000000", T)).rejects.toThrow(/didn't match/);
    const codes = await confirmEnroll(db, user.id, totp(secret, T), T);
    expect(codes).toHaveLength(10);
    expect(codes[0]).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}$/);
    const u = await reload();
    expect(u).toMatchObject({ mfaPendingSecret: null, mfaLastStep: Math.floor(T / 30000) });
    expect(u.mfaEnabledAt).not.toBeNull();
    expect(u.mfaRecoveryHashes).toHaveLength(10);
    expect(JSON.stringify(u.mfaRecoveryHashes)).not.toContain(codes[0]);
  });

  it("signs in with a code once, or a recovery code once; wrong codes run out and lock", async () => {
    const { db, user, reload } = await setup();
    const secret = await beginEnroll(db, user.id);
    const codes = await confirmEnroll(db, user.id, totp(secret, T), T);
    const later = T + 60_000;

    let token = await createChallenge(db, user.id, "/claims", later);
    expect(await answerChallenge(db, token, "nope", later)).toMatchObject({ ok: false, error: expect.stringMatching(/4 tries left/) });
    const good = await answerChallenge(db, token, totp(secret, later), later);
    expect(good).toMatchObject({ ok: true, method: "app", next: "/claims", recoveryLeft: 10 });
    // the same code can't be used again, and the challenge is gone
    expect(await answerChallenge(db, token, totp(secret, later), later)).toMatchObject({ ok: false, error: expect.stringMatching(/timed out/) });
    token = await createChallenge(db, user.id, null, later);
    expect((await answerChallenge(db, token, totp(secret, later), later)).ok).toBe(false);

    token = await createChallenge(db, user.id, null, later);
    expect(await answerChallenge(db, token, codes[3].toUpperCase().replace("-", " "), later)).toMatchObject({ ok: true, method: "recovery", recoveryLeft: 9 });
    expect(await checkCode(db, await reload(), codes[3], later)).toBeNull();

    token = await createChallenge(db, user.id, null, later);
    for (let i = 0; i < 4; i++) await answerChallenge(db, token, "111111", later);
    expect(await answerChallenge(db, token, "111111", later)).toMatchObject({ ok: false, locked: true });
    expect((await reload()).lockedUntil!.getTime()).toBeGreaterThan(later);
  });

  it("expires challenges, renews recovery codes, and turns off", async () => {
    const { db, user, reload } = await setup();
    const secret = await beginEnroll(db, user.id);
    const first = await confirmEnroll(db, user.id, totp(secret, T), T);
    const token = await createChallenge(db, user.id, null, T);
    expect(await answerChallenge(db, token, totp(secret, T + 11 * 60_000), T + 11 * 60_000)).toMatchObject({ ok: false, error: expect.stringMatching(/timed out/) });
    const fresh = await newRecovery(db, user.id);
    expect(await checkCode(db, await reload(), first[0], T)).toBeNull();
    expect(await checkCode(db, await reload(), fresh[0], T)).toBe("recovery");
    await disableMfa(db, user.id);
    expect(await reload()).toMatchObject({ mfaSecret: null, mfaEnabledAt: null, mfaRecoveryHashes: [] });
  });
});
