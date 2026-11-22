import "server-only";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import fs from "node:fs";
import path from "node:path";
import * as schema from "./schema";
import { seedDemoExtras, seedIfEmpty, seedUsersIfEmpty } from "./seed";

/*
 * Dev: embedded Postgres (PGlite) at .data/pglite — no install needed.
 * Prod: set DATABASE_URL to a real Postgres.
 * Migrations run once on first connection.
 */

type DB = ReturnType<typeof drizzlePglite<typeof schema>>;

const g = globalThis as unknown as { __toothfairyDb?: Promise<DB> };

async function connect(): Promise<DB> {
  const migrationsFolder = path.join(process.cwd(), "drizzle");
  if (process.env.DATABASE_URL) {
    const db = drizzlePg(process.env.DATABASE_URL, { schema });
    await migratePg(db, { migrationsFolder });
    return db as unknown as DB;
  }
  const dataDir = path.join(process.cwd(), ".data", "pglite");
  fs.mkdirSync(dataDir, { recursive: true });
  const client = new PGlite(dataDir);
  const db = drizzlePglite(client, { schema });
  await migratePglite(db, { migrationsFolder });
  if (process.env.TOOTHFAIRY_SEED !== "0") {
    await seedIfEmpty(db);
    await seedUsersIfEmpty(db);
    await seedDemoExtras(db);
  }
  return db;
}

export function getDb(): Promise<DB> {
  // don't cache a failed connection — retry on the next request
  g.__toothfairyDb ??= connect().catch((e) => {
    g.__toothfairyDb = undefined;
    throw e;
  });
  return g.__toothfairyDb;
}

export { schema };
