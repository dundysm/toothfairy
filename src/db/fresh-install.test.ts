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
import { loadRecallRows } from "./recall-setup";
import { runReminders } from "../jobs/reminders";
import { todayISO } from "../lib/dates";

/*
 * A brand-new install: every migration from zero, then the demo seed, in an
 * in-memory Postgres. Guards the money invariants a real practice relies on.
 */
// demo images and documents go to a scratch folder, not the dev data folder
let scratch: string;
beforeAll(async () => {
  scratch = await fs.mkdtemp(path.join(os.tmpdir(), "tf-fresh-"));
  process.env.TOOTHFAIRY_IMAGE_DIR = path.join(scratch, "images");
  process.env.TOOTHFAIRY_DOC_DIR = path.join(scratch, "documents");
});
afterAll(async () => {
  await fs.rm(scratch, { recursive: true, force: true });
});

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

    // recall: default types + rules, patients put on recall from their history, some overdue, visits linked
    const [practiceRow] = await db.select().from(schema.practices).limit(1);
    const today = todayISO(practiceRow.timezone);
    expect((await one<{ n: number }>(sql`select count(*)::int n from recall_types`)).n).toBe(4);
    expect((await one<{ n: number }>(sql`select count(*)::int n from reminder_rules`)).n).toBe(4);
    const rows = await loadRecallRows(db, practiceRow.id, today);
    expect(rows.length).toBeGreaterThan(20);
    expect(rows.filter((r) => r.typeName === "Cleaning & exam" && r.due < today).length).toBeGreaterThan(2);
    expect(rows.every((r) => r.dueSource === "history")).toBe(true);
    expect((await one<{ n: number }>(sql`select count(*)::int n from appointments where recall_type_id is not null`)).n).toBeGreaterThan(0);

    // reminders: a 10 AM run sends; running again sends nothing new; 3 AM is quiet hours
    const tenAm = new Date(`${today}T15:00:00Z`); // 10 AM EST / 11 AM EDT
    const first = await runReminders(db, practiceRow, { now: tenAm, baseUrl: "http://test.local" });
    expect(first.quiet).toBe(false);
    expect(first.sent).toBeGreaterThan(0);
    expect(first.failed).toBe(0);
    const again = await runReminders(db, practiceRow, { now: new Date(tenAm.getTime() + 15 * 60_000), baseUrl: "http://test.local" });
    expect(again.sent).toBe(0);
    const night = await runReminders(db, practiceRow, { now: new Date(`${today}T08:00:00Z`), baseUrl: "http://test.local" });
    expect(night.quiet).toBe(true);
    // every appointment reminder carries a confirm link token; texts only go to patients who agreed
    const noToken = await one<{ n: number }>(sql`select count(*)::int n from communications where purpose = 'appointment_reminder' and token_hash is null`);
    expect(noToken.n).toBe(0);
    // (not counting the STOP confirmation, or texts sent before the patient opted out)
    const badText = await one<{ n: number }>(sql`select count(*)::int n from communications c join patients p on p.id = c.patient_id left join sms_conversations sc on sc.id = c.conversation_id
      where c.channel = 'sms' and c.direction = 'out' and c.status <> 'logged' and not p.text_ok and c.purpose <> 'auto_reply' and not coalesce(sc.opt_out_patient_ids @> jsonb_build_array(c.patient_id), false)`);
    expect(badText.n).toBe(0);
    const links = await one<{ n: number }>(sql`select count(*)::int n from communications where purpose = 'appointment_reminder' and body like '%http://test.local/c/%'`);
    expect(links.n).toBeGreaterThan(0);

    // texting demo: a reply that confirmed a visit, texts waiting for a reply, an unknown number, a STOP
    const texting = await one<{ confirmed: number; waiting: number; unknown: number; stopped: number; unthreaded: number }>(sql`select
      (select count(*)::int from communications where direction = 'in' and purpose = 'confirmation' and status = 'received') confirmed,
      (select count(*)::int from sms_conversations where status = 'open' and unread > 0) waiting,
      (select count(*)::int from sms_conversations where patient_id is null) unknown,
      (select count(*)::int from sms_conversations where opted_out_at is not null) stopped,
      (select count(*)::int from communications where channel = 'sms' and conversation_id is null) unthreaded`);
    expect(texting).toEqual({ confirmed: 1, waiting: 3, unknown: 1, stopped: 1, unthreaded: 0 });

    // email demo: accounts on emailed statements (one bounced), a patient who unsubscribed; blocked addresses have email turned off
    const email = await one<{ estatements: number; bounced: number; unsubscribed: number; stillOk: number; from: string }>(sql`select
      (select count(*)::int from patients where statement_by_email) estatements,
      (select count(*)::int from email_suppressions where reason = 'bounce') bounced,
      (select count(*)::int from email_suppressions where reason = 'unsubscribe') unsubscribed,
      (select count(*)::int from patients p join email_suppressions e on e.email = lower(trim(p.email)) and e.practice_id = p.practice_id where p.email_ok) "stillOk",
      (select email_from_address from practices order by id limit 1) "from"`);
    expect(email).toEqual({ estatements: 6, bounced: 1, unsubscribed: 1, stillOk: 0, from: "hello@demo-family-dental.test" });
    // text-to-pay demo: payments on, accounts with text consent get statements by text
    const ttp = await one<{ on: boolean; texters: number; noConsent: number }>(sql`select
      (select online_payments_enabled from practices order by id limit 1) "on",
      (select count(*)::int from patients where statement_by_text) texters,
      (select count(*)::int from patients where statement_by_text and not text_ok) "noConsent"`);
    expect(ttp).toEqual({ on: true, texters: 3, noConsent: 0 });
    // payment plans + collections demo: one plan on track, one behind with interest and a late fee, accounts at each stage
    const pp = await one<{ plans: number; interest: number; late: number; stages: string; finance: boolean; held: number }>(sql`select
      (select count(*)::int from payment_plans where status = 'active') plans,
      (select count(*)::int from ledger_entries where charge_key like 'plan:%:interest:%') interest,
      (select count(*)::int from ledger_entries where charge_key like 'plan:%:late:%') late,
      (select string_agg(stage::text, ',' order by stage) from collection_accounts) stages,
      (select finance_charges_enabled from practices order by id limit 1) finance,
      (select count(*)::int from collection_accounts where hold_statements) held`);
    expect(pp).toEqual({ plans: 2, interest: 3, late: 1, stages: "working,final_notice,agency", finance: true, held: 1 });
    const unsubLinks = await one<{ n: number }>(sql`select count(*)::int n from communications where channel = 'email' and status = 'sent' and unsubscribe_hash is null`);
    expect(unsubLinks.n).toBe(0);
  }, 120_000);
});
