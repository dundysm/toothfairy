import { and, asc, eq, inArray, sql } from "drizzle-orm";
import * as s from "./schema";
import type { AnyDb } from "./recall-setup";
import { createPlan, runPlanCharges } from "./payment-plans";
import { addDays, formatDate } from "../lib/dates";
import { dueDate, installmentFor } from "../lib/payment-plan";

/**
 * Demo payment plans and collections: one plan on track, one behind (with
 * interest and late fees posted), accounts at each collections stage, two
 * past-due accounts nobody has worked yet, and finance charges switched on
 * (not run, so the preview shows what a run would do). Runs once (marker:
 * audit action seed-collections). Dev only.
 */
export async function seedCollections(db: AnyDb, P: number, today: string) {
  const [done] = await db.select({ id: s.auditEvents.id }).from(s.auditEvents).where(and(eq(s.auditEvents.practiceId, P), eq(s.auditEvents.action, "seed-collections"))).limit(1);
  if (done) return;
  const [practice] = await db.select().from(s.practices).where(eq(s.practices.id, P));
  // seven new accounts of its own, so it doesn't disturb the other demos' families
  const [{ maxChart }] = await db.select({ maxChart: sql<number>`coalesce(max(nullif(regexp_replace(${s.patients.chartNo}, '[^0-9]', '', 'g'), '')::int), 1000)` }).from(s.patients).where(eq(s.patients.practiceId, P));
  const PEOPLE: [string, string, string, string][] = [
    ["Grace", "Holloway", "1978-04-12", "214 Oak Ridge Dr"],
    ["Marcus", "Bell", "1969-09-30", "88 Lakeview Ct"],
    ["Tanya", "Pruitt", "1985-01-22", "1502 Wade Ave Apt 4"],
    ["Derek", "Simmons", "1991-07-08", "37 Brookhaven Rd"],
    ["Lorraine", "Fisk", "1957-11-03", "905 Glenwood Ave"],
    ["Owen", "Castillo", "1988-02-17", "12 Pine Hollow Ln"],
    ["Priya", "Nair", "1994-06-25", "430 Fairview St"],
  ];
  const made = await db
    .insert(s.patients)
    .values(
      PEOPLE.map(([firstName, lastName, birthDate, address1], i) => ({
        practiceId: P,
        chartNo: String(Number(maxChart) + 1 + i),
        firstName,
        lastName,
        birthDate,
        address1,
        city: "Raleigh",
        state: "NC",
        zip: "27605",
        phone: `(919) 555-01${String(60 + i).padStart(2, "0")}`,
        sex: "U" as const,
      })),
    )
    .returning({ id: s.patients.id, first: s.patients.firstName });
  for (const p of made) await db.update(s.patients).set({ guarantorId: p.id }).where(eq(s.patients.id, p.id));
  const [onTrack, behind, finalNotice, promised, agency, pastDue1, pastDue2] = made;

  const codes = await db.select().from(s.procedureCodes).where(and(eq(s.procedureCodes.practiceId, P), inArray(s.procedureCodes.code, ["D2740", "D6010", "D3330", "D2950", "D4341", "D2392", "D7210"])));
  const code = new Map(codes.map((c) => [c.code, c]));
  const [dentist] = await db.select().from(s.providers).where(and(eq(s.providers.practiceId, P), eq(s.providers.kind, "dentist"))).orderBy(asc(s.providers.id)).limit(1);

  // where each procedure is charted
  const SITE: Record<string, { tooth?: string; surfaces?: string; area?: "UR" }> = { D2740: { tooth: "19" }, D6010: { tooth: "30" }, D3330: { tooth: "3" }, D2950: { tooth: "3" }, D2392: { tooth: "14", surfaces: "MO" }, D7210: { tooth: "17" }, D4341: { area: "UR" } };
  const charge = async (g: number, c: string, cents: number, daysAgo: number) => {
    const pc = code.get(c);
    const on = addDays(today, -daysAgo);
    const site = SITE[c] ?? {};
    const [ce] = pc
      ? await db
          .insert(s.chartEntries)
          .values({ practiceId: P, patientId: g, procedureCodeId: pc.id, status: "completed", providerId: dentist?.id ?? null, feeCents: cents, completedOn: on, tooth: site.tooth ?? null, surfaces: site.surfaces ?? null, area: site.area ?? null })
          .returning({ id: s.chartEntries.id })
      : [null];
    await db.insert(s.ledgerEntries).values({ practiceId: P, patientId: g, guarantorId: g, kind: "charge", amountCents: cents, postedOn: on, description: pc ? `${pc.code} ${pc.description}` : c, providerId: dentist?.id ?? null, chartEntryId: ce?.id ?? null });
  };
  const pay = async (g: number, cents: number, on: string, method: string, plan?: { id: number; cents: number }) => {
    const [d] = await db.insert(s.deposits).values({ practiceId: P, depositedOn: on, totalCents: cents, itemCount: 1, note: "Demo history" }).returning({ id: s.deposits.id });
    const [p] = await db
      .insert(s.payments)
      .values({ practiceId: P, source: "patient", guarantorId: g, method, reference: method === "check" ? String(2000 + (cents % 997)) : null, amountCents: cents, receivedOn: on, depositId: d.id, paymentPlanId: plan?.id ?? null, planCents: plan?.cents ?? 0 })
      .returning({ id: s.payments.id });
    await db.insert(s.ledgerEntries).values({ practiceId: P, patientId: g, guarantorId: g, kind: "payment", amountCents: -cents, postedOn: on, description: "Patient payment", method, paymentId: p.id });
  };

  // 1) on track: $1,450 crown, $250 down, $1,200 over 6 months at 0%
  await charge(onTrack.id, "D2740", 145000, 75);
  await pay(onTrack.id, 25000, addDays(today, -70), "card");
  const p1 = await createPlan(db, P, onTrack.id, { principalCents: 120000, aprBps: 0, installmentCents: 20000, installments: 6, frequency: "monthly", firstDueOn: addDays(today, -40), graceDays: 10, lateFeeCents: 2500, startedOn: addDays(today, -70), note: "Crown on #19" }, null);
  await db.update(s.paymentPlans).set({ signedName: `${onTrack.first} (on paper)`, signedAt: new Date(Date.now() - 70 * 864e5) }).where(eq(s.paymentPlans.id, p1.id));
  for (const k of [0, 1]) await pay(onTrack.id, 20000, dueDate(p1.firstDueOn, "monthly", k), "card", { id: p1.id, cents: 20000 });

  // 2) behind: implant at 9.9% over 12 months, one payment made, then nothing
  await charge(behind.id, "D6010", 240000, 100);
  const p2 = await createPlan(db, P, behind.id, { principalCents: 240000, aprBps: 990, installmentCents: installmentFor(240000, 990, 12, "monthly"), installments: 12, frequency: "monthly", firstDueOn: addDays(today, -65), graceDays: 10, lateFeeCents: 2500, startedOn: addDays(today, -95), note: "Implant #30" }, null);
  await pay(behind.id, p2.installmentCents, addDays(today, -64), "check", { id: p2.id, cents: p2.installmentCents });
  await runPlanCharges(db, practice, today, null, [onTrack.id, behind.id]);

  // 3) final notice sent, promise broken, follow-up due today
  await charge(finalNotice.id, "D3330", 48000, 120);
  await charge(finalNotice.id, "D2950", 15000, 95);
  await pay(finalNotice.id, 5000, addDays(today, -60), "cash");
  const ago = (d: number) => new Date(Date.now() - d * 864e5);
  const [a3] = await db
    .insert(s.collectionAccounts)
    .values({ practiceId: P, guarantorId: finalNotice.id, stage: "final_notice", nextActionOn: today, promiseCents: 20000, promiseOn: addDays(today, -5), promiseMadeOn: addDays(today, -12), finalNoticeOn: addDays(today, -10), createdAt: ago(40), updatedAt: ago(10) })
    .returning({ id: s.collectionAccounts.id });
  await db.insert(s.collectionEvents).values([
    { practiceId: P, accountId: a3.id, kind: "letter", letter: "reminder", body: `Friendly reminder printed (pay by ${formatDate(addDays(today, -26))})`, onDate: addDays(today, -26), createdAt: ago(40) },
    { practiceId: P, accountId: a3.id, kind: "call", body: "Called, no answer. Left a voicemail asking them to call about the balance.", createdAt: ago(25) },
    { practiceId: P, accountId: a3.id, kind: "promise", body: `Promised $200.00 by ${formatDate(addDays(today, -5))} — said they get paid on Friday`, amountCents: 20000, onDate: addDays(today, -5), createdAt: ago(12) },
    { practiceId: P, accountId: a3.id, kind: "letter", letter: "final", body: `Final notice printed (pay by ${formatDate(addDays(today, 4))})`, onDate: addDays(today, 4), createdAt: ago(10) },
  ]);

  // 4) being worked, promise still open
  await charge(promised.id, "D4341", 32000, 80);
  const [a4] = await db
    .insert(s.collectionAccounts)
    .values({ practiceId: P, guarantorId: promised.id, stage: "working", nextActionOn: addDays(today, 8), promiseCents: 16000, promiseOn: addDays(today, 7), promiseMadeOn: addDays(today, -3), createdAt: ago(3), updatedAt: ago(3) })
    .returning({ id: s.collectionAccounts.id });
  await db.insert(s.collectionEvents).values([
    { practiceId: P, accountId: a4.id, kind: "call", body: `Spoke with ${promised.first}. Lost their job last month; will pay half on the 1st and call about a plan for the rest.`, createdAt: ago(3) },
    { practiceId: P, accountId: a4.id, kind: "promise", body: `Promised $160.00 by ${formatDate(addDays(today, 7))}`, amountCents: 16000, onDate: addDays(today, 7), createdAt: ago(3) },
  ]);

  // 5) at a collection agency: written off, and the agency has sent one payment
  await charge(agency.id, "D7210", 89000, 200);
  const [a5] = await db
    .insert(s.collectionAccounts)
    .values({ practiceId: P, guarantorId: agency.id, stage: "agency", agencyName: "Carolina Recovery Services", sentToAgencyOn: addDays(today, -30), writtenOffCents: 89000, holdStatements: true, finalNoticeOn: addDays(today, -60), createdAt: ago(110), updatedAt: ago(4) })
    .returning({ id: s.collectionAccounts.id });
  await db.insert(s.ledgerEntries).values({ practiceId: P, patientId: agency.id, guarantorId: agency.id, kind: "adjustment", amountCents: -89000, postedOn: addDays(today, -30), description: "Sent to collections — Carolina Recovery Services" });
  await db.insert(s.ledgerEntries).values({ practiceId: P, patientId: agency.id, guarantorId: agency.id, kind: "adjustment", amountCents: 21000, postedOn: addDays(today, -4), description: "Collection recovery — Carolina Recovery Services" });
  await pay(agency.id, 21000, addDays(today, -4), "check");
  await db.insert(s.collectionEvents).values([
    { practiceId: P, accountId: a5.id, kind: "letter", letter: "final", body: "Final notice printed", createdAt: ago(60) },
    { practiceId: P, accountId: a5.id, kind: "stage", body: "Sent to Carolina Recovery Services with $890.00 owed; $890.00 written off", amountCents: 89000, createdAt: ago(30) },
    { practiceId: P, accountId: a5.id, kind: "agency_payment", body: "$210.00 received from Carolina Recovery Services", amountCents: 21000, onDate: addDays(today, -4), createdAt: ago(4) },
  ]);

  // 6) past due, nobody has worked them yet
  await charge(pastDue1.id, "D2392", 26000, 95);
  await charge(pastDue2.id, "D2392", 21000, 70);

  if (!practice.financeAprBps) {
    await db.update(s.practices).set({ financeChargesEnabled: true, financeAprBps: 1800, financeAfterDays: 30, financeMinBalanceCents: 1000 }).where(eq(s.practices.id, P));
  }
  await db.insert(s.auditEvents).values({ practiceId: P, userId: null, actor: "Demo seed", action: "seed-collections", entity: "practice", entityId: P, data: { plans: [p1.id, p2.id], accounts: [finalNotice.id, promised.id, agency.id, pastDue1.id, pastDue2.id] } });
}
