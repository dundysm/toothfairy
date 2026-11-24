import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { describe, expect, it } from "vitest";
import * as schema from "./schema";
import { accountBalance, createPlan, planShare, postPlanCharges, runPlanCharges, settlePlan, statementPlan, summarizePlan } from "./payment-plans";
import { financePreview, postFinanceCharges } from "./finance-charges";
import { collectionList, collectionRow, recordAgencyPayment, recordLetters, recordPromise, sendToAgency, setStage } from "./collections";
import { completeOnlinePayment } from "./online-payments";
import { buildStatement } from "../lib/statement";

const s = schema;

async function setup() {
  const db = drizzle(new PGlite(), { schema });
  await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  const [practice] = await db
    .insert(s.practices)
    .values({ name: "Smile Dental", timezone: "America/New_York", financeChargesEnabled: true, financeAprBps: 1800, financeAfterDays: 30, financeMinBalanceCents: 1000 })
    .returning();
  const P = practice.id;
  const people = await db
    .insert(s.patients)
    .values([
      { practiceId: P, chartNo: "1", firstName: "Ann", lastName: "Avery" },
      { practiceId: P, chartNo: "2", firstName: "Ben", lastName: "Brooks" },
      { practiceId: P, chartNo: "3", firstName: "Cara", lastName: "Cole", noFinanceCharges: true },
    ])
    .returning();
  for (const p of people) await db.update(s.patients).set({ guarantorId: p.id }).where(eq(s.patients.id, p.id));
  const [ann, ben, cara] = people;
  await db.insert(s.ledgerEntries).values([
    { practiceId: P, patientId: ann.id, guarantorId: ann.id, kind: "charge", amountCents: 120000, postedOn: "2026-08-01", description: "Crown" },
    { practiceId: P, patientId: ben.id, guarantorId: ben.id, kind: "charge", amountCents: 40000, postedOn: "2026-07-01", description: "Fillings" },
    { practiceId: P, patientId: cara.id, guarantorId: cara.id, kind: "charge", amountCents: 30000, postedOn: "2026-07-01", description: "Root canal" },
  ]);
  const pay = async (g: number, cents: number, on: string, planId?: number, planCents = 0) => {
    const [p] = await db.insert(s.payments).values({ practiceId: P, source: "patient", guarantorId: g, method: "cash", amountCents: cents, receivedOn: on, paymentPlanId: planId ?? null, planCents }).returning();
    await db.insert(s.ledgerEntries).values({ practiceId: P, patientId: g, guarantorId: g, kind: "payment", amountCents: -cents, postedOn: on, description: "Payment", paymentId: p.id });
    return p;
  };
  const reload = async () => (await db.select().from(s.practices).where(eq(s.practices.id, P)))[0];
  return { db, practice, P, ann, ben, cara, pay, reload };
}

const annPlan = { principalCents: 120000, aprBps: 1200, installmentCents: 10662, installments: 12, frequency: "monthly" as const, firstDueOn: "2026-09-15", graceDays: 10, lateFeeCents: 2500, startedOn: "2026-08-15" };

describe("payment plans", () => {
  it("allows one active plan, never for more than the balance", async () => {
    const { db, P, ann } = await setup();
    await expect(createPlan(db, P, ann.id, { ...annPlan, principalCents: 130000 }, null)).rejects.toThrow(/more than the account owes/);
    const plan = await createPlan(db, P, ann.id, annPlan, null);
    expect(plan.disclosure.financeChargeCents).toBeGreaterThan(0);
    expect(plan.disclosure.totalOfPaymentsCents).toBe(120000 + plan.disclosure.financeChargeCents);
    await expect(createPlan(db, P, ann.id, annPlan, null)).rejects.toThrow(/already has a payment plan/);
  });

  it("posts interest and late fees once, however often it runs", async () => {
    const { db, practice, P, ann } = await setup();
    const plan = await createPlan(db, P, ann.id, annPlan, null);
    const first = await postPlanCharges(db, practice, plan, "2026-10-01", null);
    // Sept interest, and a late fee for the missed Sept payment (charged Sept 26)
    expect(first.map((c) => [c.key, c.cents, c.postedOn])).toEqual([
      [`plan:${plan.id}:interest:1`, 1200, "2026-09-15"],
      [`plan:${plan.id}:late:1`, 2500, "2026-09-26"],
    ]);
    expect(await postPlanCharges(db, practice, plan, "2026-10-01", null)).toEqual([]);
    expect(await runPlanCharges(db, practice, "2026-10-01", null)).toMatchObject({ charges: 0 });
    expect(await accountBalance(db, P, ann.id)).toBe(120000 + 1200 + 2500);
    const sum = await summarizePlan(db, plan, "2026-10-01");
    expect(sum.state).toMatchObject({ pastDueCents: 10662 + 2500, late: true });
  });

  it("puts charges on a closed day onto the first open day", async () => {
    const { db, P, ann } = await setup();
    const plan = await createPlan(db, P, ann.id, { ...annPlan, lateFeeCents: 0 }, null);
    const posted = await postPlanCharges(db, { id: P, closedThrough: "2026-09-30" }, plan, "2026-10-02", null);
    expect(posted[0]).toMatchObject({ chargeOn: "2026-09-15", postedOn: "2026-10-01" });
  });

  it("counts payments toward the plan, completes it when paid off, reopens it if a payment is voided", async () => {
    const { db, P, ann, pay } = await setup();
    const plan = await createPlan(db, P, ann.id, { ...annPlan, aprBps: 0, installmentCents: 10000, lateFeeCents: 0 }, null);
    // a payment that covers the next installment counts toward the plan
    const share = await planShare(db, P, ann.id, 10000, "2026-09-10");
    expect(share).toMatchObject({ planId: plan.id, planCents: 10000 });
    await pay(ann.id, 10000, "2026-09-10", plan.id, 10000);
    expect((await summarizePlan(db, plan, "2026-09-20")).state).toMatchObject({ pastDueCents: 0, covered: 1, balanceCents: 110000 });
    const last = await pay(ann.id, 110000, "2026-09-20", plan.id, 110000);
    expect((await settlePlan(db, plan.id, "2026-09-20"))!.status).toBe("completed");
    await db.update(s.payments).set({ voidedAt: new Date() }).where(eq(s.payments.id, last.id));
    expect((await settlePlan(db, plan.id, "2026-09-21"))!.status).toBe("active");
  });

  it("asks a statement for the installment, not the whole plan, plus anything owed outside it", async () => {
    const { db, P, ann } = await setup();
    await createPlan(db, P, ann.id, { ...annPlan, aprBps: 0, installmentCents: 10000, lateFeeCents: 0 }, null);
    await db.insert(s.ledgerEntries).values({ practiceId: P, patientId: ann.id, guarantorId: ann.id, kind: "charge", amountCents: 9000, postedOn: "2026-09-02", description: "Cleaning" });
    const plan = await statementPlan(db, P, ann.id, "2026-09-05", "2026-09-26");
    expect(plan).toMatchObject({ dueNowCents: 10000, balanceCents: 120000, pastDueCents: 0, nextDueOn: "2026-09-15" });
    const entries = (await db.select().from(s.ledgerEntries).where(eq(s.ledgerEntries.guarantorId, ann.id))).map((e) => ({ ...e, patient: "Ann" }));
    const st = buildStatement({ entries, statementDate: "2026-09-05", lastStatementDate: null, pendingInsuranceCents: 0, plan });
    expect(st.balanceCents).toBe(129000);
    expect(st.amountDueCents).toBe(19000); // $100 installment + $90 cleaning
  });

  it("counts an online payment toward the plan", async () => {
    const { db, P, ann } = await setup();
    const plan = await createPlan(db, P, ann.id, { ...annPlan, aprBps: 0, installmentCents: 10000, lateFeeCents: 0 }, null);
    const [op] = await db.insert(s.onlinePayments).values({ practiceId: P, guarantorId: ann.id, amountCents: 10000, processor: "dev", sessionId: "x1", successUrl: "/", cancelUrl: "/" }).returning();
    await completeOnlinePayment(db, { id: op.id });
    const [p] = await db.select().from(s.payments).where(eq(s.payments.guarantorId, ann.id));
    expect(p).toMatchObject({ paymentPlanId: plan.id, planCents: 10000 });
  });
});

describe("finance charges", () => {
  it("previews, skips exempt / plan accounts, and charges each account once a month", async () => {
    const { db, practice, P, ann, ben, cara } = await setup();
    await createPlan(db, P, ann.id, annPlan, null);
    const rows = await financePreview(db, practice, "2026-11-23");
    const by = new Map(rows.map((r) => [r.guarantorId, r]));
    expect(by.get(ben.id)).toMatchObject({ pastDueCents: 40000, chargeCents: 600, skip: null });
    expect(by.get(ann.id)!.skip).toBe("On a payment plan");
    expect(by.get(cara.id)!.skip).toBe("No finance charges on this account");
    const r = await postFinanceCharges(db, practice, [ann.id, ben.id, cara.id], null, "2026-11-23");
    expect(r).toMatchObject({ count: 1, cents: 600 });
    await expect(postFinanceCharges(db, practice, [ben.id], null, "2026-11-30")).rejects.toThrow(/Nothing to charge/);
    expect((await financePreview(db, practice, "2026-11-30")).find((x) => x.guarantorId === ben.id)!.skip).toBe("Already charged this month");
    // next month it's charged again (on the new balance)
    expect((await financePreview(db, practice, "2026-12-01")).find((x) => x.guarantorId === ben.id)).toMatchObject({ chargeCents: 600, skip: null });
  });

  it("won't run while off", async () => {
    const { db, practice, ben } = await setup();
    await expect(postFinanceCharges(db, { ...practice, financeChargesEnabled: false }, [ben.id], null, "2026-11-23")).rejects.toThrow(/off/);
  });
});

describe("collections", () => {
  it("lists past-due accounts, moves them through letters and promises, and to an agency", async () => {
    const { db, practice, P, ann, ben, cara, pay, reload } = await setup();
    let list = await collectionList(db, practice, "2026-11-23", "due");
    expect(list.rows.map((r) => r.guarantorId).sort()).toEqual([ann.id, ben.id, cara.id].sort());

    await recordLetters(db, P, [ben.id], "final", "2026-11-23", null);
    list = await collectionList(db, practice, "2026-11-23", "working");
    expect(list.rows).toHaveLength(1);
    expect(list.rows[0].account).toMatchObject({ stage: "final_notice", finalNoticeOn: "2026-11-23", nextActionOn: "2026-12-08" });
    expect(list.counts).toMatchObject({ due: 2, working: 1 });

    await recordPromise(db, P, ben.id, { cents: 20000, on: "2026-11-30" }, "2026-11-23", null);
    expect((await collectionRow(db, practice, "2026-12-01", ben.id))!.promise).toBe("broken");
    await pay(ben.id, 20000, "2026-11-28");
    expect((await collectionRow(db, practice, "2026-12-01", ben.id))!.promise).toBe("kept");

    // to the agency: balance written off, statements held
    const sent = await sendToAgency(db, await reload(), ben.id, { agencyName: "Acme Recovery", writeOff: true }, "2026-12-10", null);
    expect(sent).toMatchObject({ balanceCents: 20000, writtenOffCents: 20000 });
    expect(await accountBalance(db, P, ben.id)).toBe(0);
    expect((await collectionList(db, practice, "2026-12-10", "agency")).rows.map((r) => r.guarantorId)).toEqual([ben.id]);

    // the agency sends $130 (they kept a fee): recovered and paid, balance stays 0
    await recordAgencyPayment(db, await reload(), ben.id, { cents: 13000, receivedOn: "2027-01-05", reference: "Remit 42" }, "2027-01-05", null);
    expect(await accountBalance(db, P, ben.id)).toBe(0);
    const [agencyPay] = await db.select().from(s.payments).where(and(eq(s.payments.guarantorId, ben.id), eq(s.payments.amountCents, 13000)));
    expect(agencyPay.reference).toBe("Collection agency · Remit 42");

    await setStage(db, P, ben.id, "closed", "Settled", "2027-01-05", null);
    expect((await collectionRow(db, practice, "2027-01-05", ben.id))!.account).toMatchObject({ stage: "closed", holdStatements: false });
  });

  it("ends a payment plan when the account goes to an agency", async () => {
    const { db, practice, P, ann } = await setup();
    const plan = await createPlan(db, P, ann.id, annPlan, null);
    await sendToAgency(db, practice, ann.id, { agencyName: "Acme", writeOff: false }, "2026-12-01", null);
    const [p] = await db.select().from(s.paymentPlans).where(eq(s.paymentPlans.id, plan.id));
    expect(p.status).toBe("cancelled");
    expect(await accountBalance(db, P, ann.id)).toBe(120000); // kept on the account
  });
});
