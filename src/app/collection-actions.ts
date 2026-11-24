"use server";

import { and, eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { schema as s } from "@/db";
import { logContact, recordAgencyPayment, recordLetters, recordPromise, sendToAgency, setStage } from "@/db/collections";
import { postFinanceCharges } from "@/db/finance-charges";
import { LETTER_KEYS, type LetterKey } from "@/lib/collections";
import { isISODate } from "@/lib/dates";
import { parseMoney } from "@/lib/money";
import { audit, requirePermission } from "@/lib/session";

/*
 * Collections and finance charges: logging calls and promises, printing
 * letters, sending an account to an agency (and posting what it sends back),
 * the monthly finance charge run, and their settings.
 */

export type CollectionResult = { ok: true; id?: number; count?: number; cents?: number; url?: string } | { ok: false; error: string };

const id = z.coerce.number().int().positive();
const isoDate = z.string().refine(isISODate, "Enter a valid date");

function fail(e: unknown): CollectionResult {
  unstable_rethrow(e);
  if (e instanceof z.ZodError) return { ok: false, error: e.issues[0].message };
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

function cents(v: string, label: string) {
  const c = parseMoney(v.trim());
  if (!c) throw new Error(`${label}: enter an amount greater than zero, like 50 or 50.25`);
  return c;
}

async function ownGuarantor(ctx: Awaited<ReturnType<typeof requirePermission>>, guarantorId: number) {
  const [g] = await ctx.db.select().from(s.patients).where(and(eq(s.patients.practiceId, ctx.practiceId), eq(s.patients.id, id.parse(guarantorId))));
  if (!g) throw new Error("Account not found");
  if ((g.guarantorId ?? g.id) !== g.id) throw new Error("Collections are tracked on the account's guarantor");
  return g;
}

export async function logCollectionContact(input: { guarantorId: number; kind: "call" | "note"; body: string; nextActionOn: string }): Promise<CollectionResult> {
  try {
    const ctx = await requirePermission("ledger.post");
    const g = await ownGuarantor(ctx, input.guarantorId);
    const body = z.string().trim().min(2, "Write what happened").max(1000).parse(input.body);
    const next = input.nextActionOn ? isoDate.parse(input.nextActionOn) : null;
    if (next && next < ctx.today) throw new Error("The follow-up date can't be in the past");
    const accountId = await logContact(ctx.db, ctx.practiceId, g.id, { kind: z.enum(["call", "note"]).parse(input.kind), body, nextActionOn: next }, ctx.user.id);
    await audit(ctx, "log", "collection_account", accountId, { kind: input.kind });
    refresh();
    return { ok: true, id: accountId };
  } catch (e) {
    return fail(e);
  }
}

export async function recordCollectionPromise(input: { guarantorId: number; amount: string; on: string; note?: string }): Promise<CollectionResult> {
  try {
    const ctx = await requirePermission("ledger.post");
    const g = await ownGuarantor(ctx, input.guarantorId);
    const accountId = await recordPromise(ctx.db, ctx.practiceId, g.id, { cents: cents(input.amount, "Promised amount"), on: isoDate.parse(input.on), note: z.string().trim().max(200).optional().parse(input.note) || null }, ctx.today, ctx.user.id);
    await audit(ctx, "promise", "collection_account", accountId, { on: input.on });
    refresh();
    return { ok: true, id: accountId };
  } catch (e) {
    return fail(e);
  }
}

/** Log the letters on each account, then open the print page. */
export async function printCollectionLetters(input: { guarantorIds: number[]; letter: LetterKey }): Promise<CollectionResult> {
  try {
    const ctx = await requirePermission("ledger.post");
    const ids = [...new Set(z.array(id).min(1, "Pick at least one account").max(500).parse(input.guarantorIds))];
    const letter = z.enum(LETTER_KEYS as [LetterKey, ...LetterKey[]]).parse(input.letter);
    for (const g of ids) await ownGuarantor(ctx, g);
    await recordLetters(ctx.db, ctx.practiceId, ids, letter, ctx.today, ctx.user.id);
    await audit(ctx, "print_letters", "collections", null, { letter, count: ids.length });
    refresh();
    return { ok: true, count: ids.length, url: `/billing/collections/letters?letter=${letter}&ids=${ids.join(",")}` };
  } catch (e) {
    return fail(e);
  }
}

export async function setCollectionStage(input: { guarantorId: number; stage: "working" | "final_notice" | "closed"; note?: string }): Promise<CollectionResult> {
  try {
    const ctx = await requirePermission("ledger.post");
    const g = await ownGuarantor(ctx, input.guarantorId);
    const stage = z.enum(["working", "final_notice", "closed"]).parse(input.stage);
    const accountId = await setStage(ctx.db, ctx.practiceId, g.id, stage, z.string().trim().max(200).optional().parse(input.note) || null, ctx.today, ctx.user.id);
    await audit(ctx, "stage", "collection_account", accountId, { stage });
    refresh();
    return { ok: true, id: accountId };
  } catch (e) {
    return fail(e);
  }
}

/** Writing the balance off is a credit adjustment, so it needs the reverse/refund permission. */
export async function sendAccountToAgency(input: { guarantorId: number; agencyName: string; writeOff: boolean }): Promise<CollectionResult> {
  try {
    const ctx = await requirePermission(input.writeOff ? "ledger.reverse" : "ledger.post");
    const g = await ownGuarantor(ctx, input.guarantorId);
    const agencyName = z.string().trim().min(2, "Enter the agency's name").max(100).parse(input.agencyName);
    const r = await sendToAgency(ctx.db, ctx.practice, g.id, { agencyName, writeOff: !!input.writeOff }, ctx.today, ctx.user.id);
    await audit(ctx, "send_to_agency", "collection_account", r.accountId, { agencyName, balanceCents: r.balanceCents, writtenOffCents: r.writtenOffCents });
    refresh();
    return { ok: true, id: r.accountId, cents: r.writtenOffCents };
  } catch (e) {
    return fail(e);
  }
}

export async function recordAgencyPaymentAction(input: { guarantorId: number; amount: string; receivedOn: string; reference?: string }): Promise<CollectionResult> {
  try {
    const ctx = await requirePermission("ledger.post");
    const g = await ownGuarantor(ctx, input.guarantorId);
    const r = await recordAgencyPayment(
      ctx.db,
      ctx.practice,
      g.id,
      { cents: cents(input.amount, "Amount"), receivedOn: isoDate.parse(input.receivedOn), reference: z.string().trim().max(60).optional().parse(input.reference) || null },
      ctx.today,
      ctx.user.id,
    );
    await audit(ctx, "receive", "payment", r.paymentId, { from: "collection agency", recoveredCents: r.recoveredCents });
    refresh();
    return { ok: true, id: r.paymentId };
  } catch (e) {
    return fail(e);
  }
}

const letterText = z.object({ title: z.string().trim().max(120), body: z.string().trim().max(4000) });
const collectionSettings = z.object({
  collectionAfterDays: z.coerce.number().int().min(30, "At least 30 days").max(365),
  collectionMin: z.string(),
  letters: z.object({ reminder: letterText, past_due: letterText, final: letterText }),
});

export async function saveCollectionSettings(input: z.input<typeof collectionSettings>): Promise<CollectionResult> {
  try {
    const ctx = await requirePermission("practice.manage");
    const v = collectionSettings.parse(input);
    const min = parseMoney(v.collectionMin.trim() || "0");
    if (min == null) throw new Error("Smallest balance: enter an amount like 25");
    await ctx.db.update(s.practices).set({ collectionAfterDays: v.collectionAfterDays, collectionMinCents: min, collectionLetters: v.letters }).where(eq(s.practices.id, ctx.practiceId));
    await audit(ctx, "update", "practice", ctx.practiceId, { collectionAfterDays: v.collectionAfterDays, collectionMinCents: min, letters: true });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- finance charges

const financeInput = z.object({
  enabled: z.boolean(),
  apr: z.string(),
  afterDays: z.coerce.number().int().refine((d) => [30, 60, 90].includes(d), "Pick 30, 60 or 90 days"),
  minBalance: z.string(),
  minCharge: z.string(),
});

export async function saveFinanceSettings(input: z.input<typeof financeInput>): Promise<CollectionResult> {
  try {
    const ctx = await requirePermission("practice.manage");
    const v = financeInput.parse(input);
    const aprText = v.apr.trim() || "0";
    if (!/^\d{1,2}(\.\d{1,2})?$/.test(aprText)) throw new Error("Rate: enter a yearly percentage like 18 or 12.5");
    const aprBps = Math.round(Number(aprText) * 100);
    if (aprBps > 3600) throw new Error("A yearly rate over 36% isn't allowed here (and is illegal in most states)");
    if (v.enabled && aprBps <= 0) throw new Error("Set a rate above 0% to turn finance charges on");
    const minBalance = parseMoney(v.minBalance.trim() || "0");
    const minCharge = parseMoney(v.minCharge.trim() || "0");
    if (minBalance == null || minCharge == null) throw new Error("Enter amounts like 10 or 0.50");
    await ctx.db
      .update(s.practices)
      .set({ financeChargesEnabled: v.enabled, financeAprBps: aprBps, financeAfterDays: v.afterDays, financeMinBalanceCents: minBalance, financeMinChargeCents: minCharge })
      .where(eq(s.practices.id, ctx.practiceId));
    await audit(ctx, "update", "practice", ctx.practiceId, { financeChargesEnabled: v.enabled, financeAprBps: aprBps, financeAfterDays: v.afterDays });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** The monthly run: billing staff or the owner. */
export async function runFinanceCharges(guarantorIds: number[]): Promise<CollectionResult> {
  try {
    const ctx = await requirePermission("ledger.close");
    const ids = z.array(id).min(1, "Pick at least one account").max(5000).parse(guarantorIds);
    const r = await postFinanceCharges(ctx.db, ctx.practice, ids, ctx.user.id, ctx.today);
    await audit(ctx, "run", "finance_charges", r.runId, { count: r.count, cents: r.cents });
    refresh();
    return { ok: true, id: r.runId, count: r.count, cents: r.cents };
  } catch (e) {
    return fail(e);
  }
}
