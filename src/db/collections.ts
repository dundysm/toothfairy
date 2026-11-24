import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import * as s from "./schema";
import type { AnyDb } from "./recall-setup";
import { activePlanSummaries, type PlanSummary } from "./payment-plans";
import { pendingInsurance } from "./finance-charges";
import { ageAccount, owedLongerThan } from "../lib/aging";
import { addDays, formatDate } from "../lib/dates";
import { money } from "../lib/money";
import { LETTER_LABEL, LETTER_PAY_DAYS, promiseStatus, STAGE_LABEL, type LetterKey, type PromiseStatus, type Stage } from "../lib/collections";

/*
 * Collections: the past-due list, each account's collection log, promises
 * to pay, letters, and handing an account to a collection agency (optionally
 * writing the balance off, and posting what the agency later sends back).
 */

type Practice = typeof s.practices.$inferSelect;
export type CollectionAccount = typeof s.collectionAccounts.$inferSelect;
export type CollectionView = "due" | "working" | "agency" | "closed";

export class CollectionError extends Error {}

export type CollectionRow = {
  guarantorId: number;
  name: string;
  first: string;
  chartNo: string;
  phone: string | null;
  email: string | null;
  address: { address1: string | null; city: string | null; state: string | null; zip: string | null };
  balanceCents: number;
  aging: { current: number; d31_60: number; d61_90: number; over90: number };
  /** owed longer than the practice's cut-off, less insurance still expected */
  pastDueCents: number;
  /** owed more than 30 days (what letters call past due) */
  over30Cents: number;
  pendingInsuranceCents: number;
  lastPayment: { on: string; cents: number } | null;
  lastStatement: string | null;
  plan: { id: number; pastDueCents: number; late: boolean; balanceCents: number } | null;
  account: CollectionAccount | null;
  promise: PromiseStatus | null;
  paidSincePromiseCents: number;
  /** why it's on the past-due list */
  reason: string | null;
};

async function buildRows(db: AnyDb, practice: Practice, today: string, only?: number[]): Promise<CollectionRow[]> {
  const P = practice.id;
  let ids: number[];
  if (only) ids = only;
  else {
    const [owing, tracked] = await Promise.all([
      db.select({ g: s.ledgerEntries.guarantorId }).from(s.ledgerEntries).where(eq(s.ledgerEntries.practiceId, P)).groupBy(s.ledgerEntries.guarantorId).having(sql`sum(${s.ledgerEntries.amountCents}) > 0`),
      db.select({ g: s.collectionAccounts.guarantorId }).from(s.collectionAccounts).where(eq(s.collectionAccounts.practiceId, P)),
    ]);
    ids = [...new Set([...owing.map((o) => o.g), ...tracked.map((t) => t.g)])];
  }
  if (!ids.length) return [];
  const [people, entries, pays, statements, pending, plans, accounts] = await Promise.all([
    db.select().from(s.patients).where(and(eq(s.patients.practiceId, P), inArray(s.patients.id, ids))),
    db.select({ g: s.ledgerEntries.guarantorId, amountCents: s.ledgerEntries.amountCents, postedOn: s.ledgerEntries.postedOn }).from(s.ledgerEntries).where(and(eq(s.ledgerEntries.practiceId, P), inArray(s.ledgerEntries.guarantorId, ids))),
    db
      .select({ g: s.payments.guarantorId, on: s.payments.receivedOn, cents: s.payments.amountCents })
      .from(s.payments)
      .where(and(eq(s.payments.practiceId, P), inArray(s.payments.guarantorId, ids), eq(s.payments.source, "patient"), isNull(s.payments.voidedAt)))
      .orderBy(desc(s.payments.receivedOn), desc(s.payments.id)),
    db.select({ g: s.statements.guarantorId, last: sql<string>`max(${s.statements.statementDate})::text` }).from(s.statements).where(and(eq(s.statements.practiceId, P), inArray(s.statements.guarantorId, ids))).groupBy(s.statements.guarantorId),
    pendingInsurance(db, P, ids),
    activePlanSummaries(db, P, today, ids),
    db.select().from(s.collectionAccounts).where(and(eq(s.collectionAccounts.practiceId, P), inArray(s.collectionAccounts.guarantorId, ids))),
  ]);
  const byG = new Map<number, { amountCents: number; postedOn: string }[]>();
  for (const e of entries) byG.set(e.g, [...(byG.get(e.g) ?? []), e]);
  const lastStmt = new Map(statements.map((x) => [x.g, x.last]));
  const acct = new Map(accounts.map((a) => [a.guarantorId, a]));
  return people.map((p) => {
    const es = byG.get(p.id) ?? [];
    const a = ageAccount(es, today);
    const pend = pending.get(p.id) ?? 0;
    const room = Math.max(0, a.balance - pend);
    const pastDue = Math.min(owedLongerThan(es, today, practice.collectionAfterDays), room);
    const plan: PlanSummary | undefined = plans.get(p.id);
    const account = acct.get(p.id) ?? null;
    const myPays = pays.filter((x) => x.g === p.id);
    const paidSince = account?.promiseMadeOn ? myPays.filter((x) => x.on >= account.promiseMadeOn!).reduce((t, x) => t + x.cents, 0) : 0;
    let reason: string | null = null;
    if (plan) {
      if (plan.state.late) reason = `Payment plan ${money(plan.state.pastDueCents)} behind`;
    } else if (pastDue >= practice.collectionMinCents) reason = `${money(pastDue)} owed over ${practice.collectionAfterDays} days`;
    return {
      guarantorId: p.id,
      name: `${p.lastName}, ${p.firstName}`,
      first: p.preferredName ?? p.firstName,
      chartNo: p.chartNo,
      phone: p.phone,
      email: p.email,
      address: { address1: p.address1, city: p.city, state: p.state, zip: p.zip },
      balanceCents: a.balance,
      aging: { current: a.current, d31_60: a.d31_60, d61_90: a.d61_90, over90: a.over90 },
      pastDueCents: pastDue,
      over30Cents: Math.min(a.d31_60 + a.d61_90 + a.over90, room),
      pendingInsuranceCents: pend,
      lastPayment: myPays[0] ? { on: myPays[0].on, cents: myPays[0].cents } : null,
      lastStatement: lastStmt.get(p.id) ?? null,
      plan: plan ? { id: plan.plan.id, pastDueCents: plan.state.pastDueCents, late: plan.state.late, balanceCents: plan.state.balanceCents } : null,
      account,
      promise: account ? promiseStatus(account, paidSince, today) : null,
      paidSincePromiseCents: paidSince,
      reason,
    };
  });
}

const inView = (r: CollectionRow, v: CollectionView) => {
  const stage = r.account?.stage;
  if (v === "due") return (!stage || stage === "closed") && !!r.reason;
  if (v === "working") return stage === "working" || stage === "final_notice";
  return stage === v;
};

/** One tab of the collections list, plus how many accounts are on each tab. */
export async function collectionList(db: AnyDb, practice: Practice, today: string, view: CollectionView) {
  const rows = await buildRows(db, practice, today);
  const counts = { due: 0, working: 0, agency: 0, closed: 0 } as Record<CollectionView, number>;
  for (const r of rows) for (const v of Object.keys(counts) as CollectionView[]) if (inView(r, v)) counts[v]++;
  const list = rows.filter((r) => inView(r, view));
  if (view === "working") {
    // follow-ups due first, then broken promises, then most owed
    list.sort((a, b) => (a.account!.nextActionOn ?? "9999").localeCompare(b.account!.nextActionOn ?? "9999") || Number(b.promise === "broken") - Number(a.promise === "broken") || b.balanceCents - a.balanceCents);
  } else if (view === "due") list.sort((a, b) => b.aging.over90 - a.aging.over90 || b.pastDueCents - a.pastDueCents);
  else list.sort((a, b) => (b.account!.updatedAt?.getTime() ?? 0) - (a.account!.updatedAt?.getTime() ?? 0));
  return { rows: list, counts };
}

export async function collectionRow(db: AnyDb, practice: Practice, today: string, guarantorId: number) {
  return (await buildRows(db, practice, today, [guarantorId]))[0] ?? null;
}

export function collectionEvents(db: AnyDb, practiceId: number, accountId: number) {
  return db
    .select({ event: s.collectionEvents, by: s.users.name })
    .from(s.collectionEvents)
    .leftJoin(s.users, eq(s.users.id, s.collectionEvents.createdBy))
    .where(and(eq(s.collectionEvents.practiceId, practiceId), eq(s.collectionEvents.accountId, accountId)))
    .orderBy(desc(s.collectionEvents.createdAt), desc(s.collectionEvents.id));
}

/** The account's collection record, made (as Working) if there isn't one yet; a closed one is reopened. */
export async function ensureAccount(db: AnyDb, practiceId: number, guarantorId: number, userId: number | null) {
  await db.insert(s.collectionAccounts).values({ practiceId, guarantorId, createdBy: userId }).onConflictDoNothing();
  const [a] = await db.select().from(s.collectionAccounts).where(and(eq(s.collectionAccounts.practiceId, practiceId), eq(s.collectionAccounts.guarantorId, guarantorId)));
  if (a.stage === "closed") {
    const [r] = await db.update(s.collectionAccounts).set({ stage: "working", updatedAt: new Date() }).where(eq(s.collectionAccounts.id, a.id)).returning();
    await logEvent(db, practiceId, a.id, { kind: "stage", body: "Reopened" }, userId);
    return r;
  }
  return a;
}

export async function getAccount(db: AnyDb, practiceId: number, guarantorId: number) {
  const [a] = await db.select().from(s.collectionAccounts).where(and(eq(s.collectionAccounts.practiceId, practiceId), eq(s.collectionAccounts.guarantorId, guarantorId)));
  return a ?? null;
}

type EventInput = { kind: (typeof s.collectionEvents.$inferInsert)["kind"]; body: string; letter?: string | null; amountCents?: number | null; onDate?: string | null };

export async function logEvent(db: AnyDb, practiceId: number, accountId: number, e: EventInput, userId: number | null) {
  const [row] = await db.insert(s.collectionEvents).values({ practiceId, accountId, ...e, createdBy: userId }).returning();
  await db.update(s.collectionAccounts).set({ updatedAt: new Date() }).where(eq(s.collectionAccounts.id, accountId));
  return row;
}

/** A call or note, with the next follow-up date. */
export async function logContact(db: AnyDb, practiceId: number, guarantorId: number, input: { kind: "call" | "note"; body: string; nextActionOn: string | null }, userId: number | null) {
  const a = await ensureAccount(db, practiceId, guarantorId, userId);
  if (a.stage === "agency" && input.kind === "call") throw new CollectionError("The agency is collecting this account. Log a note instead.");
  await logEvent(db, practiceId, a.id, { kind: input.kind, body: input.body }, userId);
  await db.update(s.collectionAccounts).set({ nextActionOn: input.nextActionOn }).where(eq(s.collectionAccounts.id, a.id));
  return a.id;
}

export async function recordPromise(db: AnyDb, practiceId: number, guarantorId: number, input: { cents: number; on: string; note?: string | null }, today: string, userId: number | null) {
  if (input.on < today) throw new CollectionError("The promised date can't be in the past");
  const a = await ensureAccount(db, practiceId, guarantorId, userId);
  if (a.stage === "agency") throw new CollectionError("The agency is collecting this account");
  await db.update(s.collectionAccounts).set({ promiseCents: input.cents, promiseOn: input.on, promiseMadeOn: today, nextActionOn: addDays(input.on, 1) }).where(eq(s.collectionAccounts.id, a.id));
  await logEvent(db, practiceId, a.id, { kind: "promise", body: `Promised ${money(input.cents)} by ${formatDate(input.on)}${input.note ? ` — ${input.note}` : ""}`, amountCents: input.cents, onDate: input.on }, userId);
  return a.id;
}

/** Printing letters: logged on each account; a final notice moves the account to Final notice. */
export async function recordLetters(db: AnyDb, practiceId: number, guarantorIds: number[], letter: LetterKey, today: string, userId: number | null) {
  const payBy = addDays(today, LETTER_PAY_DAYS);
  for (const g of guarantorIds) {
    const a = await ensureAccount(db, practiceId, g, userId);
    if (a.stage === "agency") throw new CollectionError("One of these accounts is at a collection agency — leave it out");
    await logEvent(db, practiceId, a.id, { kind: "letter", body: `${LETTER_LABEL[letter]} printed (pay by ${formatDate(payBy)})`, letter, onDate: payBy }, userId);
    const next = addDays(payBy, 1);
    await db
      .update(s.collectionAccounts)
      .set({
        ...(letter === "final" ? { stage: "final_notice" as const, finalNoticeOn: today } : {}),
        nextActionOn: a.nextActionOn && a.nextActionOn < next ? a.nextActionOn : next,
      })
      .where(eq(s.collectionAccounts.id, a.id));
  }
  return payBy;
}

/** Hand the account to a collection agency: statements stop, any payment plan ends, and (usually) the balance is written off. */
export async function sendToAgency(db: AnyDb, practice: Practice, guarantorId: number, input: { agencyName: string; writeOff: boolean }, today: string, userId: number | null) {
  if (practice.closedThrough && today <= practice.closedThrough) throw new CollectionError("Today is closed. Reopen it first.");
  const a = await ensureAccount(db, practice.id, guarantorId, userId);
  if (a.stage === "agency") throw new CollectionError(`Already at ${a.agencyName ?? "an agency"}`);
  const [bal] = await db.select({ total: sql<number>`coalesce(sum(${s.ledgerEntries.amountCents}), 0)::int` }).from(s.ledgerEntries).where(and(eq(s.ledgerEntries.practiceId, practice.id), eq(s.ledgerEntries.guarantorId, guarantorId)));
  if (bal.total <= 0) throw new CollectionError("This account doesn't owe anything");
  const writeOff = input.writeOff ? bal.total : 0;
  await db.transaction(async (tx) => {
    if (writeOff) {
      await tx.insert(s.ledgerEntries).values({
        practiceId: practice.id,
        patientId: guarantorId,
        guarantorId,
        kind: "adjustment",
        amountCents: -writeOff,
        postedOn: today,
        description: `Sent to collections — ${input.agencyName}`,
        createdBy: userId,
      });
    }
    await tx
      .update(s.paymentPlans)
      .set({ status: "cancelled", endedAt: new Date(), endedBy: userId, endReason: `Sent to collections (${input.agencyName})` })
      .where(and(eq(s.paymentPlans.practiceId, practice.id), eq(s.paymentPlans.guarantorId, guarantorId), eq(s.paymentPlans.status, "active")));
    await tx
      .update(s.collectionAccounts)
      .set({ stage: "agency", agencyName: input.agencyName, sentToAgencyOn: today, writtenOffCents: writeOff, holdStatements: true, nextActionOn: null, promiseCents: null, promiseOn: null, promiseMadeOn: null, updatedAt: new Date() })
      .where(eq(s.collectionAccounts.id, a.id));
    await tx.insert(s.collectionEvents).values({
      practiceId: practice.id,
      accountId: a.id,
      kind: "stage",
      body: `Sent to ${input.agencyName} with ${money(bal.total)} owed${writeOff ? `; ${money(writeOff)} written off` : " (balance kept on the account)"}`,
      amountCents: bal.total,
      createdBy: userId,
    });
  });
  return { accountId: a.id, balanceCents: bal.total, writtenOffCents: writeOff };
}

/**
 * Money the agency sent us. If the balance was written off, the recovered
 * amount is charged back first (so the account nets to zero) and then paid.
 */
export async function recordAgencyPayment(db: AnyDb, practice: Practice, guarantorId: number, input: { cents: number; receivedOn: string; reference: string | null }, today: string, userId: number | null) {
  if (input.receivedOn > today) throw new CollectionError("A payment can't be dated in the future");
  if (practice.closedThrough && input.receivedOn <= practice.closedThrough) throw new CollectionError("That day is closed. Use a later date.");
  const a = await getAccount(db, practice.id, guarantorId);
  if (!a || a.stage !== "agency") throw new CollectionError("This account isn't at a collection agency");
  const prior = await db.select({ cents: s.collectionEvents.amountCents }).from(s.collectionEvents).where(and(eq(s.collectionEvents.accountId, a.id), eq(s.collectionEvents.kind, "agency_payment")));
  const recoveredSoFar = Math.min(a.writtenOffCents, prior.reduce((t, p) => t + (p.cents ?? 0), 0));
  const recover = Math.min(input.cents, a.writtenOffCents - recoveredSoFar);
  const reference = ["Collection agency", input.reference].filter(Boolean).join(" · ");
  const paymentId = await db.transaction(async (tx) => {
    if (recover > 0) {
      await tx.insert(s.ledgerEntries).values({ practiceId: practice.id, patientId: guarantorId, guarantorId, kind: "adjustment", amountCents: recover, postedOn: input.receivedOn, description: `Collection recovery — ${a.agencyName}`, createdBy: userId });
    }
    const [pay] = await tx
      .insert(s.payments)
      .values({ practiceId: practice.id, source: "patient", guarantorId, method: "check", reference, amountCents: input.cents, receivedOn: input.receivedOn, createdBy: userId })
      .returning({ id: s.payments.id });
    await tx.insert(s.ledgerEntries).values({ practiceId: practice.id, patientId: guarantorId, guarantorId, kind: "payment", amountCents: -input.cents, postedOn: input.receivedOn, description: `Payment from ${a.agencyName}`, method: "check", reference, paymentId: pay.id, createdBy: userId });
    await tx.insert(s.collectionEvents).values({ practiceId: practice.id, accountId: a.id, kind: "agency_payment", body: `${money(input.cents)} received from ${a.agencyName}`, amountCents: input.cents, onDate: input.receivedOn, createdBy: userId });
    await tx.update(s.collectionAccounts).set({ updatedAt: new Date() }).where(eq(s.collectionAccounts.id, a.id));
    return pay.id;
  });
  return { paymentId, recoveredCents: recover };
}

export async function setStage(db: AnyDb, practiceId: number, guarantorId: number, stage: Exclude<Stage, "agency">, note: string | null, today: string, userId: number | null) {
  const a = stage === "closed" ? await getAccount(db, practiceId, guarantorId) : await ensureAccount(db, practiceId, guarantorId, userId);
  if (!a) throw new CollectionError("This account isn't in collections");
  if (a.stage === stage) return a.id;
  await db
    .update(s.collectionAccounts)
    .set({
      stage,
      ...(stage === "closed" ? { holdStatements: false, nextActionOn: null, promiseCents: null, promiseOn: null, promiseMadeOn: null } : {}),
      ...(stage === "final_notice" ? { finalNoticeOn: today } : {}),
      ...(a.stage === "agency" && stage !== "closed" ? { holdStatements: false } : {}),
    })
    .where(eq(s.collectionAccounts.id, a.id));
  await logEvent(db, practiceId, a.id, { kind: "stage", body: `${STAGE_LABEL[stage]}${note ? ` — ${note}` : ""}` }, userId);
  return a.id;
}

/** Accounts whose statements are on hold (at an agency). */
export async function heldAccounts(db: AnyDb, practiceId: number) {
  const rows = await db.select({ g: s.collectionAccounts.guarantorId }).from(s.collectionAccounts).where(and(eq(s.collectionAccounts.practiceId, practiceId), eq(s.collectionAccounts.holdStatements, true)));
  return new Set(rows.map((r) => r.g));
}

/** For the letters print page: rows in name order. */
export async function letterRows(db: AnyDb, practice: Practice, today: string, guarantorIds: number[]) {
  const rows = await buildRows(db, practice, today, guarantorIds);
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

