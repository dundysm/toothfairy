import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "./schema";
import { seedDemoExtras, seedIfEmpty, seedUsersIfEmpty } from "./seed";
import { catalogGaps, runReport } from "./report-builder";
import { checkSpec, SOURCES, starters, type ReportSpec, type SourceKey } from "../lib/report-builder";
import { todayISO } from "../lib/dates";

let scratch: string;
let db: ReturnType<typeof drizzle<typeof schema>>;
let env: { P: number; today: string; tz: string };

beforeAll(async () => {
  scratch = await fs.mkdtemp(path.join(os.tmpdir(), "tf-reports-"));
  process.env.TOOTHFAIRY_IMAGE_DIR = path.join(scratch, "images");
  process.env.TOOTHFAIRY_DOC_DIR = path.join(scratch, "documents");
  db = drizzle(new PGlite(), { schema });
  await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  await seedIfEmpty(db);
  await seedUsersIfEmpty(db);
  await seedDemoExtras(db);
  const [p] = await db.select().from(schema.practices);
  env = { P: p.id, today: todayISO(p.timezone), tz: p.timezone };
}, 120_000);
afterAll(async () => {
  await fs.rm(scratch, { recursive: true, force: true });
});

const run = (spec: unknown, limit = 1000) => {
  const c = checkSpec(spec);
  if (!c.ok) throw new Error(c.error);
  return runReport(db, env, c.spec, limit);
};
const one = async <T>(q: ReturnType<typeof sql>) => (await db.execute(q)).rows[0] as T;

describe("report builder queries", () => {
  it("has SQL for every field in the catalog", () => {
    expect(catalogGaps()).toEqual([]);
  });

  it("runs every field of every source, as a list and summarized", async () => {
    for (const k of Object.keys(SOURCES) as SourceKey[]) {
      const fields = SOURCES[k].fields.filter((f) => f.key !== "_rows");
      const list = await run({ source: k, columns: fields.map((f) => ({ field: f.key })) }, 5);
      expect(list.columns.length, k).toBe(fields.length);
      if (k !== "claims") expect(list.count, k).toBeGreaterThan(0); // the demo has no claims; the SQL still runs
      // group by every field in turn, with a count
      for (const f of fields) await run({ source: k, columns: [{ field: f.key }, { field: "_rows" }] }, 5);
    }
  }, 60_000);

  it("runs every ready-made report", async () => {
    for (const s of starters(env.today)) await run(s.spec);
  });

  it("lists with filters and totals that match the ledger", async () => {
    const r = await run({ source: "ledger", columns: [{ field: "posted_on" }, { field: "kind" }, { field: "amount" }], filters: [{ field: "kind", op: "in", value: ["charge"] }] }, 3);
    const db_ = await one<{ n: number; cents: number }>(sql`select count(*)::int n, sum(amount_cents)::int cents from ledger_entries where practice_id = ${env.P} and kind = 'charge'`);
    expect(r).toMatchObject({ count: db_.n, truncated: true, summary: false });
    expect(r.rows).toHaveLength(3);
    expect(r.totals).toEqual([null, null, db_.cents]);
    expect(r.rows.every((row) => row[1] === "charge")).toBe(true);
  });

  it("summarizes by group with sums and counts", async () => {
    const r = await run({ source: "procedures", columns: [{ field: "provider" }, { field: "_rows" }, { field: "fee", agg: "sum" }], filters: [{ field: "status", op: "in", value: ["completed"] }], sort: [{ field: "fee", dir: "desc" }] });
    const db_ = await one<{ n: number; cents: number; groups: number }>(
      sql`select count(*)::int n, sum(fee_cents)::int cents, count(distinct provider_id)::int groups from chart_entries where practice_id = ${env.P} and status = 'completed'`,
    );
    expect(r.summary).toBe(true);
    expect(r.count).toBe(r.rows.length);
    expect(r.totals[1]).toBe(db_.n);
    expect(r.totals[2]).toBe(db_.cents);
    const fees = r.rows.map((row) => Number(row[2]));
    expect(fees).toEqual([...fees].sort((a, b) => b - a));
  });

  it("treats filter values as data, never SQL", async () => {
    const nasty = "x'); drop table patients; --";
    const r = await run({ source: "patients", columns: [{ field: "name" }], filters: [{ field: "last_name", op: "contains", value: nasty }, { field: "city", op: "eq", value: "%" }] });
    expect(r.count).toBe(0);
    const pct = await run({ source: "patients", columns: [{ field: "name" }], filters: [{ field: "last_name", op: "contains", value: "%" }] });
    expect(pct.count).toBe(0); // a literal %, not a wildcard
    expect((await one<{ n: number }>(sql`select count(*)::int n from patients`)).n).toBeGreaterThan(0);
  });

  it("only ever reads the practice's own rows", async () => {
    const [other] = await db.insert(schema.practices).values({ name: "Other Dental" }).returning();
    await db.insert(schema.patients).values({ practiceId: other.id, chartNo: "1", firstName: "Zed", lastName: "Outsider" });
    const r = await run({ source: "patients", columns: [{ field: "name" }], filters: [{ field: "last_name", op: "eq", value: "outsider" }] } satisfies Partial<ReportSpec>);
    expect(r.count).toBe(0);
    const theirs = await runReport(db, { ...env, P: other.id }, { source: "patients", columns: [{ field: "name" }], filters: [], sort: [] }, 10);
    expect(theirs.rows).toEqual([["Outsider, Zed"]]);
  });

  it("works out recall due dates the same way the recall list does", async () => {
    const r = await run({ source: "recalls", columns: [{ field: "chart_no" }, { field: "recall_type" }, { field: "due" }], filters: [{ field: "active", op: "yes" }] });
    const { loadRecallRows } = await import("./recall-setup");
    const list = await loadRecallRows(db, env.P, env.today, { includeInactive: true });
    const want = new Map(list.map((x) => [`${x.chartNo}|${x.typeName}`, x.due]));
    expect(r.rows.length).toBeGreaterThan(0);
    for (const [chart, type, due] of r.rows) expect(due, `${chart} ${type}`).toBe(want.get(`${chart}|${type}`));
  });
});
