import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { describe, expect, it } from "vitest";
import * as schema from "./schema";
import { seedDemoExtras, seedIfEmpty, seedUsersIfEmpty } from "./seed";

/*
 * A brand-new install: every migration from zero, then the demo seed, in an
 * in-memory Postgres. Guards the money invariants a real practice relies on.
 */
describe("fresh install", () => {
  it("migrates, seeds, and keeps payments, ledger and deposits consistent", async () => {
    const db = drizzle(new PGlite(), { schema });
    await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
    await seedIfEmpty(db);
    await seedUsersIfEmpty(db);
    await seedDemoExtras(db);
    await seedDemoExtras(db); // idempotent

    const one = async <T>(q: ReturnType<typeof sql>) => ((await db.execute(q)).rows[0] as T);

    // every payment in the ledger belongs to a received-payment record
    const orphans = await one<{ n: number }>(sql`select count(*)::int n from ledger_entries where kind in ('payment','insurance_payment') and payment_id is null`);
    expect(orphans.n).toBe(0);

    // each payment's allocations add up to the payment
    const mismatched = await one<{ n: number }>(sql`
      select count(*)::int n from payments p
      where p.voided_at is null
        and p.amount_cents <> -(select coalesce(sum(l.amount_cents), 0) from ledger_entries l where l.payment_id = p.id)`);
    expect(mismatched.n).toBe(0);

    // nothing received in the future; deposits hold exactly their payments
    const future = await one<{ n: number }>(sql`select count(*)::int n from payments where received_on > current_date + 1`);
    expect(future.n).toBe(0);
    const badDeposits = await one<{ n: number }>(sql`
      select count(*)::int n from deposits d
      where d.total_cents <> (select coalesce(sum(amount_cents), 0) from payments where deposit_id = d.id)
         or d.item_count <> (select count(*) from payments where deposit_id = d.id)`);
    expect(badDeposits.n).toBe(0);
    const deposits = await one<{ n: number }>(sql`select count(*)::int n from deposits`);
    expect(deposits.n).toBeGreaterThan(0);

    // the practice has statement defaults
    const practice = await one<{ statement_due_days: number; statement_message: string | null }>(sql`select statement_due_days, statement_message from practices limit 1`);
    expect(practice.statement_due_days).toBe(21);
    expect(practice.statement_message).toBeTruthy();

    // clinical demo data: templates, finalized perio exams, signed notes whose hash matches the text
    const tpl = await one<{ n: number }>(sql`select count(*)::int n from note_templates`);
    expect(tpl.n).toBe(5);
    const exams = await one<{ n: number }>(sql`select count(*)::int n from perio_exams where finalized_at is not null`);
    expect(exams.n).toBe(4);
    const badHash = await one<{ n: number }>(sql`select count(*)::int n from clinical_notes where status = 'signed' and content_hash <> encode(sha256(convert_to(body, 'UTF8')), 'hex')`);
    expect(badHash.n).toBe(0);
  }, 120_000);
});
