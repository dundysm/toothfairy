import { and, desc, eq, inArray, sql } from "drizzle-orm";
import * as s from "./schema";
import type { AnyDb } from "./recall-setup";
import { activePlanSummaries } from "./payment-plans";
import { financeCharge, financeDescription, periodOf, type FinanceSettings } from "../lib/finance-charges";

/*
 * The monthly finance charge run. The preview and the run use the same
 * rules; each account is charged at most once a month (charge key
 * "finance:YYYY-MM"), so running it twice charges nobody twice.
 * Accounts on a payment plan (it has its own interest and late fees), at a
 * collection agency, or marked "no finance charges" are skipped.
 */

type Practice = typeof s.practices.$inferSelect;

export const financeSettings = (p: Practice): FinanceSettings => ({
  aprBps: p.financeAprBps,
  afterDays: p.financeAfterDays,
  minBalanceCents: p.financeMinBalanceCents,
  minChargeCents: p.financeMinChargeCents,
});

/** Insurance we still expect per account: open claims' expected amounts. */
export async function pendingInsurance(db: AnyDb, practiceId: number, guarantorIds?: number[]) {
  if (guarantorIds && !guarantorIds.length) return new Map<number, number>();
  const g = sql`coalesce(${s.patients.guarantorId}, ${s.patients.id})`;
  const rows = await db
    .select({ guarantorId: sql<number>`${g}`.as("g"), pending: sql<number>`coalesce(sum(${s.claimLines.expectedCents}), 0)::int` })
    .from(s.claims)
    .innerJoin(s.claimLines, eq(s.claimLines.claimId, s.claims.id))
    .innerJoin(s.patients, eq(s.patients.id, s.claims.patientId))
    .where(and(eq(s.claims.practiceId, practiceId), eq(s.claims.kind, "claim"), inArray(s.claims.status, ["draft", "sent", "accepted"]), guarantorIds ? inArray(g, guarantorIds) : undefined))
    .groupBy(g);
  return new Map(rows.map((r) => [Number(r.guarantorId), r.pending]));
}

export type FinanceRow = { guarantorId: number; name: string; chartNo: string; balanceCents: number; pastDueCents: number; chargeCents: number; skip: string | null };

export async function financePreview(db: AnyDb, practice: Practice, today: string): Promise<FinanceRow[]> {
  const P = practice.id;
  const owing = await db
    .select({ guarantorId: s.ledgerEntries.guarantorId })
    .from(s.ledgerEntries)
    .where(eq(s.ledgerEntries.practiceId, P))
    .groupBy(s.ledgerEntries.guarantorId)
    .having(sql`sum(${s.ledgerEntries.amountCents}) > 0`);
  const ids = owing.map((o) => o.guarantorId);
  if (!ids.length) return [];
  const key = `finance:${periodOf(today)}`;
  const [people, entries, pending, plans, agency, charged] = await Promise.all([
    db.select({ id: s.patients.id, first: s.patients.firstName, last: s.patients.lastName, chartNo: s.patients.chartNo, exempt: s.patients.noFinanceCharges }).from(s.patients).where(and(eq(s.patients.practiceId, P), inArray(s.patients.id, ids))),
    db.select({ guarantorId: s.ledgerEntries.guarantorId, amountCents: s.ledgerEntries.amountCents, postedOn: s.ledgerEntries.postedOn }).from(s.ledgerEntries).where(and(eq(s.ledgerEntries.practiceId, P), inArray(s.ledgerEntries.guarantorId, ids))),
    pendingInsurance(db, P, ids),
    activePlanSummaries(db, P, today, ids),
    db.select({ g: s.collectionAccounts.guarantorId }).from(s.collectionAccounts).where(and(eq(s.collectionAccounts.practiceId, P), eq(s.collectionAccounts.stage, "agency"))),
    db.select({ g: s.ledgerEntries.guarantorId }).from(s.ledgerEntries).where(and(eq(s.ledgerEntries.practiceId, P), eq(s.ledgerEntries.chargeKey, key), sql`${s.ledgerEntries.reversesId} is null`)),
  ]);
  const atAgency = new Set(agency.map((a) => a.g));
  const already = new Set(charged.map((c) => c.g));
  const byG = new Map<number, { amountCents: number; postedOn: string }[]>();
  for (const e of entries) byG.set(e.guarantorId, [...(byG.get(e.guarantorId) ?? []), e]);
  const settings = financeSettings(practice);
  return people
    .map((p) => {
      const r = financeCharge(byG.get(p.id) ?? [], pending.get(p.id) ?? 0, today, settings);
      const skip = p.exempt
        ? "No finance charges on this account"
        : plans.has(p.id)
          ? "On a payment plan"
          : atAgency.has(p.id)
            ? "At a collection agency"
            : already.has(p.id)
              ? "Already charged this month"
              : r.skip;
      return { guarantorId: p.id, name: `${p.last}, ${p.first}`, chartNo: p.chartNo, balanceCents: r.balanceCents, pastDueCents: r.pastDueCents, chargeCents: skip ? 0 : r.chargeCents, skip };
    })
    .sort((a, b) => Number(!!a.skip) - Number(!!b.skip) || a.name.localeCompare(b.name));
}

export class FinanceError extends Error {}

/** Post this month's finance charges to the chosen accounts (only those the preview would charge). */
export async function postFinanceCharges(db: AnyDb, practice: Practice, guarantorIds: number[], userId: number | null, today: string) {
  if (!practice.financeChargesEnabled || practice.financeAprBps <= 0) throw new FinanceError("Finance charges are off. Turn them on and set a rate first.");
  if (practice.closedThrough && today <= practice.closedThrough) throw new FinanceError("Today is already closed. Reopen it to post finance charges.");
  const want = new Set(guarantorIds);
  const rows = (await financePreview(db, practice, today)).filter((r) => !r.skip && want.has(r.guarantorId));
  if (!rows.length) throw new FinanceError("Nothing to charge — every account you picked is skipped or already charged this month.");
  const period = periodOf(today);
  return db.transaction(async (tx) => {
    const [run] = await tx
      .insert(s.financeChargeRuns)
      .values({ practiceId: practice.id, period, runOn: today, aprBps: practice.financeAprBps, afterDays: practice.financeAfterDays, count: 0, totalCents: 0, createdBy: userId })
      .returning({ id: s.financeChargeRuns.id });
    let count = 0;
    let cents = 0;
    for (const r of rows) {
      const ins = await tx
        .insert(s.ledgerEntries)
        .values({
          practiceId: practice.id,
          patientId: r.guarantorId,
          guarantorId: r.guarantorId,
          kind: "adjustment",
          amountCents: r.chargeCents,
          postedOn: today,
          description: financeDescription(practice.financeAprBps, r.pastDueCents),
          chargeKey: `finance:${period}`,
          chargeRunId: run.id,
          createdBy: userId,
        })
        .onConflictDoNothing()
        .returning({ id: s.ledgerEntries.id });
      if (ins.length) {
        count++;
        cents += r.chargeCents;
      }
    }
    if (!count) throw new FinanceError("These accounts were just charged — refresh the page.");
    await tx.update(s.financeChargeRuns).set({ count, totalCents: cents }).where(eq(s.financeChargeRuns.id, run.id));
    return { runId: run.id, count, cents };
  });
}

export function listFinanceRuns(db: AnyDb, practiceId: number, limit = 12) {
  return db
    .select({ run: s.financeChargeRuns, by: s.users.name })
    .from(s.financeChargeRuns)
    .leftJoin(s.users, eq(s.users.id, s.financeChargeRuns.createdBy))
    .where(eq(s.financeChargeRuns.practiceId, practiceId))
    .orderBy(desc(s.financeChargeRuns.id))
    .limit(limit);
}
