import { describe, expect, it } from "vitest";
import { ageAccount, owedLongerThan } from "./aging";
import { financeCharge, financeDescription } from "./finance-charges";
import { DEFAULT_LETTERS, fillLetter, practiceLetters, promiseStatus } from "./collections";
import { amortize, checkTerms, countFor, disclosure, dueDate, installmentFor, planChargesDue, planDueBy, planState, splitTowardPlan, type PlanTerms } from "./payment-plan";

const terms = (over: Partial<PlanTerms> = {}): PlanTerms => ({
  principalCents: 120000,
  aprBps: 0,
  installmentCents: 10000,
  installments: 12,
  frequency: "monthly",
  firstDueOn: "2026-01-15",
  graceDays: 10,
  lateFeeCents: 0,
  ...over,
});

describe("schedule", () => {
  it("keeps the day of the month, clamped to short months", () => {
    expect([0, 1, 2, 3].map((k) => dueDate("2026-01-31", "monthly", k))).toEqual(["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"]);
    expect(dueDate("2026-01-15", "monthly", 12)).toBe("2027-01-15");
    expect(dueDate("2026-01-15", "biweekly", 2)).toBe("2026-02-12");
    expect(dueDate("2026-01-15", "weekly", 1)).toBe("2026-01-22");
  });

  it("splits a 0% plan evenly, last payment taking the remainder", () => {
    expect(installmentFor(100000, 0, 3, "monthly")).toBe(33334);
    const rows = amortize(terms({ principalCents: 100000, installmentCents: 33334, installments: 3 }));
    expect(rows.map((r) => r.paymentCents)).toEqual([33334, 33334, 33332]);
    expect(rows.at(-1)!.balanceAfterCents).toBe(0);
    expect(disclosure(100000, 0, rows)).toEqual({ amountFinancedCents: 100000, financeChargeCents: 0, totalOfPaymentsCents: 100000, aprBps: 0 });
  });

  it("amortizes with interest like a standard loan", () => {
    // $1,200 at 12% for 12 months: $106.62 a month, $79.44 interest
    const pay = installmentFor(120000, 1200, 12, "monthly");
    expect(pay).toBe(10662);
    const rows = amortize(terms({ aprBps: 1200, installmentCents: pay }));
    expect(rows).toHaveLength(12);
    expect(rows[0]).toMatchObject({ interestCents: 1200, principalCents: 9462 });
    expect(rows.at(-1)!.balanceAfterCents).toBe(0);
    const d = disclosure(120000, 1200, rows);
    expect(d.financeChargeCents).toBe(rows.reduce((a, r) => a + r.paymentCents, 0) - 120000);
    expect(d.financeChargeCents).toBeGreaterThan(7900);
    expect(d.financeChargeCents).toBeLessThan(8000);
  });

  it("works out the count from a payment amount", () => {
    expect(countFor(120000, 0, 10000, "monthly")).toBe(12);
    expect(countFor(120000, 0, 9999, "monthly")).toBe(13);
    expect(countFor(120000, 1200, 10662, "monthly")).toBe(12);
    expect(() => countFor(120000, 1200, 1200, "monthly")).toThrow(/doesn't cover the interest/);
  });

  it("rejects terms that don't add up", () => {
    expect(() => checkTerms(terms({ principalCents: 200000 }), 150000)).toThrow(/more than the account owes/);
    expect(() => checkTerms(terms({ installments: 6 }), 120000)).toThrow(/twice the others/);
    expect(() => checkTerms(terms({ graceDays: 7, frequency: "weekly" }), 120000)).toThrow(/Grace period/);
    expect(checkTerms(terms(), 120000)).toHaveLength(12);
  });
});

describe("plan state", () => {
  const t = terms();
  const rows = amortize(t);
  const totals = (payments: { on: string; cents: number }[], feesCents = 0) => ({ payments, interestCents: 0, feesCents });

  it("is current before the first due date", () => {
    const st = planState(t, rows, totals([]), "2026-01-10");
    expect(st).toMatchObject({ balanceCents: 120000, pastDueCents: 0, nextDue: { dueOn: "2026-01-15", cents: 10000 }, late: false, paidOff: false });
  });

  it("is past due when an installment is missed, late after the grace period", () => {
    expect(planState(t, rows, totals([]), "2026-01-20")).toMatchObject({ pastDueCents: 10000, late: false, nextDue: { dueOn: "2026-02-15" } });
    expect(planState(t, rows, totals([]), "2026-01-26").late).toBe(true);
    expect(planState(t, rows, totals([{ on: "2026-01-15", cents: 10000 }]), "2026-01-26")).toMatchObject({ pastDueCents: 0, covered: 1, late: false });
  });

  it("asks for everything left after the last date, and nothing once paid off", () => {
    const paid = Array.from({ length: 10 }, (_, i) => ({ on: dueDate("2026-01-15", "monthly", i), cents: 10000 }));
    expect(planState(t, rows, totals(paid), "2027-01-01")).toMatchObject({ pastDueCents: 20000, nextDue: null });
    const all = planState(t, rows, totals([...paid, { on: "2026-11-20", cents: 20000 }]), "2026-11-21");
    expect(all).toMatchObject({ balanceCents: 0, paidOff: true, pastDueCents: 0, nextDue: null });
  });

  it("counts installments due by a statement's due date", () => {
    const st = planState(t, rows, totals([]), "2026-01-20");
    expect(planDueBy(st, rows, "2026-01-20", "2026-02-10")).toBe(10000);
    expect(planDueBy(st, rows, "2026-01-20", "2026-02-15")).toBe(20000);
  });
});

describe("plan charges", () => {
  it("charges the agreed interest exactly when paid on time", () => {
    const pay = installmentFor(120000, 1200, 12, "monthly");
    const t = terms({ aprBps: 1200, installmentCents: pay });
    const rows = amortize(t);
    const payments = rows.map((r) => ({ on: r.dueOn, cents: r.paymentCents }));
    const charges = planChargesDue(7, t, rows, payments, new Map(), "2027-06-01");
    expect(charges.map((c) => c.cents)).toEqual(rows.map((r) => r.interestCents));
    expect(charges[0]).toMatchObject({ key: "plan:7:interest:1", chargeOn: "2026-01-15" });
  });

  it("posts nothing twice and only what's due", () => {
    const t = terms({ aprBps: 1200, installmentCents: 10662 });
    const rows = amortize(t);
    const first = planChargesDue(1, t, rows, [], new Map(), "2026-02-20");
    expect(first.map((c) => c.key)).toEqual(["plan:1:interest:1", "plan:1:interest:2"]);
    const posted = new Map(first.map((c) => [c.key, c.cents]));
    expect(planChargesDue(1, t, rows, [], posted, "2026-02-20")).toEqual([]);
    // unpaid: the second month's interest is on principal plus nothing paid
    expect(first[1].cents).toBe(1200);
  });

  it("keeps charging interest after the schedule while principal is owed", () => {
    const t = terms({ principalCents: 30000, aprBps: 1200, installmentCents: 10101, installments: 3 });
    const rows = amortize(t);
    const charges = planChargesDue(1, t, rows, [], new Map(), "2026-06-15");
    expect(charges.map((c) => c.n)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("charges a late fee the day after the grace period, not when paid in time", () => {
    const t = terms({ lateFeeCents: 2500, graceDays: 10 });
    const rows = amortize(t);
    expect(planChargesDue(1, t, rows, [], new Map(), "2026-01-25")).toEqual([]);
    expect(planChargesDue(1, t, rows, [], new Map(), "2026-01-26")).toEqual([{ key: "plan:1:late:1", kind: "late", n: 1, cents: 2500, chargeOn: "2026-01-26" }]);
    expect(planChargesDue(1, t, rows, [{ on: "2026-01-25", cents: 10000 }], new Map(), "2026-01-26")).toEqual([]);
    // paid ahead: no fee for the second month either
    expect(planChargesDue(1, t, rows, [{ on: "2026-01-02", cents: 30000 }], new Map(), "2026-03-30")).toEqual([]);
  });

  it("splits a payment: plan due first, then other charges, then paying ahead", () => {
    const p = { planDueNowCents: 10000, planBalanceCents: 50000, otherBalanceCents: 8000 };
    expect(splitTowardPlan(10000, p)).toBe(10000);
    expect(splitTowardPlan(15000, p)).toBe(10000);
    expect(splitTowardPlan(25000, p)).toBe(17000);
    expect(splitTowardPlan(4000, p)).toBe(4000);
    expect(splitTowardPlan(99999, { ...p, planBalanceCents: 10000 })).toBe(10000);
  });
});

describe("finance charges", () => {
  const f = { aprBps: 1800, afterDays: 30, minBalanceCents: 1000, minChargeCents: 0 };
  const entries = [
    { amountCents: 24000, postedOn: "2026-09-01" },
    { amountCents: 10000, postedOn: "2026-11-10" },
    { amountCents: -4000, postedOn: "2026-11-12" },
  ];

  it("charges 1/12 of the APR on money older than the cut-off", () => {
    expect(owedLongerThan(entries, "2026-11-23", 30)).toBe(20000);
    expect(ageAccount(entries, "2026-11-23").balance).toBe(30000);
    expect(financeCharge(entries, 0, "2026-11-23", f)).toEqual({ balanceCents: 30000, pastDueCents: 20000, chargeCents: 300, skip: null });
    expect(financeDescription(1800, 20000)).toBe("Finance charge — 1.50% of $200.00 past due");
  });

  it("doesn't charge on insurance still expected, small balances, or new charges", () => {
    expect(financeCharge(entries, 25000, "2026-11-23", f)).toMatchObject({ pastDueCents: 5000, chargeCents: 75 });
    expect(financeCharge([{ amountCents: 900, postedOn: "2026-01-01" }], 0, "2026-11-23", f).skip).toMatch(/less than \$10/);
    expect(financeCharge([{ amountCents: 9000, postedOn: "2026-11-01" }], 0, "2026-11-23", f).skip).toMatch(/older than 30 days/);
  });

  it("applies a minimum charge only when there is a charge", () => {
    const min = { ...f, minChargeCents: 100 };
    expect(financeCharge([{ amountCents: 2000, postedOn: "2026-01-01" }], 0, "2026-11-23", min).chargeCents).toBe(100);
  });
});

describe("collections", () => {
  it("fills letters and falls back to the built-in wording", () => {
    const l = practiceLetters({ reminder: { title: "Hi", body: "Owe {balance}, {first}. {oops}" }, final: { title: " ", body: "" } });
    expect(fillLetter(l.reminder.body, { balance: "$10.00", first: "Ann" })).toBe("Owe $10.00, Ann. {oops}");
    expect(l.final).toEqual(DEFAULT_LETTERS.final);
  });

  it("tracks a promise to pay", () => {
    const p = { promiseCents: 5000, promiseOn: "2026-11-30" };
    expect(promiseStatus(p, 0, "2026-11-23")).toBe("open");
    expect(promiseStatus(p, 5000, "2026-12-05")).toBe("kept");
    expect(promiseStatus(p, 2000, "2026-12-01")).toBe("broken");
    expect(promiseStatus({ promiseCents: null, promiseOn: null }, 0, "2026-12-01")).toBeNull();
  });
});
