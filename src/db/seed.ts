import { and, asc, count, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import * as s from "./schema";
import { addDays, todayISO } from "../lib/dates";
import { hashPassword } from "../lib/password";
import { npiFrom9 } from "../lib/claim-check";
import { createHash } from "node:crypto";
import { emptyChart, type PerioTeeth } from "../lib/perio";
import { ensureRecallDefaults, syncRecalls } from "./recall-setup";
import { storeImage } from "./image-store";
import { demoFilm, demoPano } from "./demo-xray";
import { MOUNT_TEMPLATES } from "../lib/mounts";
import { ensureBookingDefaults } from "./booking";
import { ensureFormDefaults } from "./forms";
import { canonical } from "../lib/forms";
import { addWorkingDays, subtractWorkingDays } from "../lib/lab";
import { createLabCase, markReceived, markSeated, markSent, remakeCase } from "./lab";
import { ensureRxDefaults, reviewRx, writeRx } from "./rx";
import { createReferral, type NewReferral } from "./referrals";
import { storeDocument } from "./doc-store";
import { demoInsuranceCard, demoPdf } from "./demo-docs";
import { hygieneEvents, hygieneVisits } from "./reappointment";
import { seedTexting } from "./demo-texting";
import { seedEmail, seedTextToPay } from "./demo-email";
import { seedCollections } from "./demo-billing";

/*
 * Demo practice. Runs once, when the database has no practices.
 *
 * NOTE: CDT codes are ADA-copyrighted. Descriptions below are our own short
 * wording for development. Production must load the licensed CDT file.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = PgDatabase<any, typeof s>;

type CodeSeed = [
  code: string,
  description: string,
  abbr: string,
  category: (typeof s.codeCategory.enumValues)[number],
  area: "mouth" | "tooth" | "surface" | "quadrant" | "arch",
  minutes: number,
  feeDollars: number,
];

const CODES: CodeSeed[] = [
  ["D0120", "Periodic exam", "PerEx", "diagnostic", "mouth", 10, 65],
  ["D0140", "Limited exam, problem focused", "LimEx", "diagnostic", "mouth", 20, 85],
  ["D0150", "Comprehensive exam", "CompEx", "diagnostic", "mouth", 30, 105],
  ["D0210", "Full mouth x-rays", "FMX", "diagnostic", "mouth", 20, 150],
  ["D0220", "Periapical x-ray, first", "PA", "diagnostic", "tooth", 5, 35],
  ["D0274", "Bitewings, four films", "4BW", "diagnostic", "mouth", 10, 75],
  ["D0330", "Panoramic x-ray", "Pano", "diagnostic", "mouth", 10, 120],
  ["D1110", "Prophylaxis, adult", "Pro", "preventive", "mouth", 60, 110],
  ["D1120", "Prophylaxis, child", "ChPro", "preventive", "mouth", 40, 80],
  ["D1206", "Fluoride varnish", "Fl", "preventive", "mouth", 5, 40],
  ["D1351", "Sealant, per tooth", "Seal", "preventive", "tooth", 10, 55],
  ["D2330", "Resin composite, anterior, 1 surface", "C1A", "restorative", "surface", 30, 175],
  ["D2331", "Resin composite, anterior, 2 surfaces", "C2A", "restorative", "surface", 40, 215],
  ["D2391", "Resin composite, posterior, 1 surface", "C1P", "restorative", "surface", 40, 190],
  ["D2392", "Resin composite, posterior, 2 surfaces", "C2P", "restorative", "surface", 50, 245],
  ["D2393", "Resin composite, posterior, 3 surfaces", "C3P", "restorative", "surface", 60, 295],
  ["D2740", "Crown, porcelain/ceramic", "CrnPC", "restorative", "tooth", 90, 1250],
  ["D2950", "Core buildup", "BU", "restorative", "tooth", 30, 285],
  ["D3310", "Root canal, anterior", "RCTA", "endodontics", "tooth", 90, 850],
  ["D3330", "Root canal, molar", "RCTM", "endodontics", "tooth", 120, 1250],
  ["D4341", "Scaling & root planing, 4+ teeth, per quadrant", "SRP4", "periodontics", "quadrant", 45, 260],
  ["D4342", "Scaling & root planing, 1-3 teeth, per quadrant", "SRP1", "periodontics", "quadrant", 30, 190],
  ["D4910", "Periodontal maintenance", "PerMn", "periodontics", "mouth", 60, 150],
  ["D6010", "Implant body, surgical placement", "Impl", "prosthodontics", "tooth", 90, 2200],
  ["D7140", "Extraction, erupted tooth", "Ext", "oral_surgery", "tooth", 30, 195],
  ["D7210", "Extraction, surgical", "SExt", "oral_surgery", "tooth", 60, 325],
  ["D9110", "Palliative treatment of pain", "Pall", "adjunctive", "mouth", 20, 95],
  ["D9944", "Occlusal guard, hard, full arch", "NG", "adjunctive", "arch", 30, 550],
  // charted findings (not billed)
  ["X-CARIES", "Caries", "Car", "condition", "surface", 0, 0],
  ["X-MISSING", "Missing tooth", "Miss", "condition", "tooth", 0, 0],
  ["X-FRACT", "Fractured tooth", "Frac", "condition", "tooth", 0, 0],
  ["X-WATCH", "Watch", "Wtch", "condition", "surface", 0, 0],
  ["X-IMPACT", "Impacted tooth", "Imp", "condition", "tooth", 0, 0],
];

const FIRST = ["Maria", "James", "Aisha", "Daniel", "Priya", "Robert", "Lena", "Marcus", "Sofia", "Ethan", "Grace", "Omar", "Hannah", "Luis", "Chloe", "Noah", "Mei", "Andre", "Fatima", "Tyler", "Nora", "Samuel", "Ivy", "Kevin"];
const LAST = ["Johnson", "Patel", "Nguyen", "Garcia", "Okafor", "Kim", "Schmidt", "Rossi", "Haddad", "Brooks", "Silva", "Chen"];

// deterministic PRNG so the demo is the same every time
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

export async function seedIfEmpty(db: AnyDb): Promise<void> {
  const existing = await db.select({ id: s.practices.id }).from(s.practices).limit(1);
  if (existing.length) return;

  const rand = rng(42);
  const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
  const today = todayISO("America/New_York");

  await db.transaction(async (tx) => {
    const [practice] = await tx
      .insert(s.practices)
      .values({ name: "Demo Family Dental", timezone: "America/New_York" })
      .returning();
    const P = practice.id;

    const [loc] = await tx
      .insert(s.locations)
      .values({ practiceId: P, name: "Main Office", address: "100 Main St", phone: "(555) 010-2000" })
      .returning();

    const ops = await tx
      .insert(s.operatories)
      .values([
        { practiceId: P, locationId: loc.id, name: "Op 1", sort: 1 },
        { practiceId: P, locationId: loc.id, name: "Op 2", sort: 2 },
        { practiceId: P, locationId: loc.id, name: "Hyg 1", sort: 3 },
        { practiceId: P, locationId: loc.id, name: "Hyg 2", sort: 4 },
      ])
      .returning();

    const provs = await tx
      .insert(s.providers)
      .values([
        { practiceId: P, kind: "dentist", firstName: "Elena", lastName: "Reyes", abbr: "DDS1", color: "#4f7cff" },
        { practiceId: P, kind: "dentist", firstName: "Sam", lastName: "Whitaker", abbr: "DDS2", color: "#9b59ff" },
        { practiceId: P, kind: "hygienist", firstName: "Jordan", lastName: "Lee", abbr: "HYG1", color: "#18a999" },
        { practiceId: P, kind: "hygienist", firstName: "Casey", lastName: "Morgan", abbr: "HYG2", color: "#e08a1e" },
      ])
      .returning();
    const [dds1, dds2, hyg1, hyg2] = provs;

    const codes = await tx
      .insert(s.procedureCodes)
      .values(
        CODES.map(([code, description, abbr, category, treatmentArea, defaultMinutes]) => ({
          practiceId: P,
          code,
          description,
          abbr,
          category,
          treatmentArea,
          defaultMinutes,
        })),
      )
      .returning();
    const byCode = new Map(codes.map((c) => [c.code, c]));
    const feeOf = new Map(CODES.map((c) => [c[0], c[6] * 100]));

    const [ucr] = await tx.insert(s.feeSchedules).values({ practiceId: P, name: "Standard (UCR)" }).returning();
    await tx.insert(s.fees).values(
      codes.filter((c) => c.category !== "condition").map((c) => ({
        feeScheduleId: ucr.id,
        procedureCodeId: c.id,
        amountCents: feeOf.get(c.code)!,
      })),
    );
    await tx.update(s.practices).set({ defaultFeeScheduleId: ucr.id }).where(eq(s.practices.id, P));

    const carriers = await tx
      .insert(s.carriers)
      .values([
        { practiceId: P, name: "Delta Dental (demo)", payerId: "DEMO01" },
        { practiceId: P, name: "MetLife Dental (demo)", payerId: "DEMO02" },
      ])
      .returning();
    const plans = await tx
      .insert(s.insurancePlans)
      .values(
        carriers.map((c, i) => ({
          practiceId: P,
          carrierId: c.id,
          employer: i === 0 ? "Acme Corp" : "Globex",
          groupNumber: `G-${1000 + i}`,
          annualMaxCents: 150000,
          deductibleCents: 5000,
          coverage: { diagnostic: 100, preventive: 100, restorative: 80, endodontics: 80, periodontics: 80, oral_surgery: 80, prosthodontics: 50 },
        })),
      )
      .returning();

    // --- families
    let chart = 1000;
    const allPatients: (typeof s.patients.$inferSelect)[] = [];
    for (let f = 0; f < 12; f++) {
      const last = LAST[f];
      const size = 1 + Math.floor(rand() * 3);
      let guarantorId: number | null = null;
      for (let m = 0; m < size; m++) {
        const isChild = m >= 2 || (m === 1 && rand() < 0.4);
        const year = isChild ? 2012 + Math.floor(rand() * 10) : 1960 + Math.floor(rand() * 40);
        const birth = `${year}-${String(1 + Math.floor(rand() * 12)).padStart(2, "0")}-${String(1 + Math.floor(rand() * 28)).padStart(2, "0")}`;
        const [p]: (typeof s.patients.$inferSelect)[] = await tx
          .insert(s.patients)
          .values({
            practiceId: P,
            chartNo: String(++chart),
            firstName: FIRST[(f * 2 + m * 5) % FIRST.length],
            lastName: last,
            birthDate: birth,
            sex: pick(["F", "M"] as const),
            phone: `(555) 01${f % 10}-${String(1000 + Math.floor(rand() * 8999))}`,
            email: `${last.toLowerCase()}${f}${m}@example.com`,
            address1: `${100 + f * 7} Oak Ave`,
            city: "Springfield",
            state: "MD",
            zip: "21000",
            guarantorId,
            primaryProviderId: f % 2 === 0 ? dds1.id : dds2.id,
            medicalAlerts: rand() < 0.15 ? pick(["Premedicate — joint replacement", "Blood thinners (warfarin)", "Latex allergy", "Hypertension"]) : null,
            allergies: rand() < 0.2 ? pick(["Penicillin", "Codeine", "Latex"]) : null,
            ...demoContactPrefs(chart),
          })
          .returning();
        if (guarantorId === null) {
          guarantorId = p.id;
          await tx.update(s.patients).set({ guarantorId: p.id }).where(eq(s.patients.id, p.id));
          p.guarantorId = p.id;
          if (rand() < 0.75) {
            await tx.insert(s.patientInsurance).values({
              practiceId: P,
              patientId: p.id,
              planId: pick(plans).id,
              subscriberPatientId: p.id,
              subscriberMemberId: `M${Math.floor(rand() * 1e8)}`,
              relationship: "self",
            });
          }
        }
        allPatients.push(p);
      }
    }

    // --- history: hygiene visits (most current, some overdue for recall) + payments, and some treatment plans
    const dueSoon = new Set<number>(); // overdue or due within ~2 weeks: kept off the demo schedule so the recall list has work
    for (const p of allPatients) {
      const child = Number(today.slice(0, 4)) - Number(p.birthDate!.slice(0, 4)) < 14;
      const r0 = rand();
      const lastAgo = r0 < 0.6 ? 20 + Math.floor(rand() * 150) : r0 < 0.85 ? 185 + Math.floor(rand() * 115) : 300 + Math.floor(rand() * 150);
      const visitDays = [lastAgo, ...(rand() < 0.6 ? [lastAgo + 180 + Math.floor(rand() * 20)] : [])];
      if (lastAgo > 165) dueSoon.add(p.id);
      for (const [v, ago] of visitDays.entries()) {
        const day = addDays(today, -ago);
        const prov = rand() < 0.5 ? hyg1 : hyg2;
        const work = child ? ["D0120", "D1120", "D1206"] : v === 0 || rand() < 0.3 ? ["D0120", "D0274", "D1110"] : ["D0120", "D1110"];
        for (const code of work) {
          const c = byCode.get(code)!;
          const fee = feeOf.get(code)!;
          const [ce] = await tx
            .insert(s.chartEntries)
            .values({ practiceId: P, patientId: p.id, procedureCodeId: c.id, status: "completed", providerId: prov.id, feeCents: fee, completedOn: day })
            .returning();
          await tx.insert(s.ledgerEntries).values({
            practiceId: P,
            patientId: p.id,
            guarantorId: p.guarantorId!,
            kind: "charge",
            amountCents: fee,
            postedOn: day,
            description: `${c.code} ${c.description}`,
            providerId: prov.id,
            chartEntryId: ce.id,
          });
        }
        // most visits get paid in part or in full
        const total = work.reduce((a, c) => a + feeOf.get(c)!, 0);
        const r = rand();
        if (r < 0.8) {
          const paid = r < 0.55 ? total : Math.round(total * 0.6);
          const fromInsurance = rand() < 0.5;
          const method = fromInsurance ? pick(["eft", "check"]) : pick(["card", "cash", "check"]);
          const payDay = [addDays(day, Math.floor(rand() * 20)), today].sort()[0]; // never in the future
          const reference = method === "check" ? String(1000 + Math.floor(rand() * 9000)) : null;
          const [pay] = await tx
            .insert(s.payments)
            .values({ practiceId: P, source: fromInsurance ? "insurance" : "patient", guarantorId: p.guarantorId!, method, reference, amountCents: paid, receivedOn: payDay })
            .returning({ id: s.payments.id });
          await tx.insert(s.ledgerEntries).values({
            practiceId: P,
            patientId: p.id,
            guarantorId: p.guarantorId!,
            kind: fromInsurance ? "insurance_payment" : "payment",
            amountCents: -paid,
            postedOn: payDay,
            description: fromInsurance ? "Insurance payment" : "Patient payment",
            method,
            reference,
            paymentId: pay.id,
          });
        }
      }
      // findings + plan
      if (rand() < 0.5) {
        const tooth = String(pick([3, 4, 5, 12, 13, 14, 19, 20, 21, 28, 29, 30]));
        const surf = pick(["O", "MO", "DO", "MOD"]);
        await tx.insert(s.chartEntries).values({ practiceId: P, patientId: p.id, procedureCodeId: byCode.get("X-CARIES")!.id, tooth, surfaces: surf, status: "condition" });
        const code = surf.length === 1 ? "D2391" : surf.length === 2 ? "D2392" : "D2393";
        const [tp] = await tx.insert(s.treatmentPlans).values({ practiceId: P, patientId: p.id }).returning();
        await tx.insert(s.chartEntries).values({
          practiceId: P,
          patientId: p.id,
          procedureCodeId: byCode.get(code)!.id,
          tooth,
          surfaces: surf,
          status: "planned",
          providerId: p.primaryProviderId,
          treatmentPlanId: tp.id,
          feeCents: feeOf.get(code)!,
        });
      }
      if (rand() < 0.25) {
        await tx.insert(s.chartEntries).values({ practiceId: P, patientId: p.id, procedureCodeId: byCode.get("X-MISSING")!.id, tooth: pick(["1", "16", "17", "32"]), status: "condition" });
      }
      if (rand() < 0.3) {
        const tooth = String(pick([2, 3, 14, 15, 18, 19, 30, 31]));
        await tx.insert(s.chartEntries).values({ practiceId: P, patientId: p.id, procedureCodeId: byCode.get("D2740")!.id, tooth, status: "existing" });
      }
    }

    // --- schedule: today and the next/previous few days
    const dentistOps = [ops[0], ops[1]];
    const hygOps = [ops[2], ops[3]];
    for (let d = -2; d <= 5; d++) {
      const date = addDays(today, d);
      const dow = new Date(date + "T12:00:00Z").getUTCDay();
      if (dow === 0 || dow === 6) continue;
      const used = new Set<number>();
      const bookable = allPatients.filter((x) => !dueSoon.has(x.id));
      const book = async (op: typeof ops[number], provId: number, start: number, dur: number, reason: string) => {
        let p = pick(bookable);
        for (let tries = 0; used.has(p.id) && tries < 10; tries++) p = pick(bookable);
        used.add(p.id);
        const status: (typeof s.appointmentStatus.enumValues)[number] =
          d < 0 ? (rand() < 0.9 ? "complete" : "broken") : d === 0 ? pick(["confirmed", "arrived", "scheduled", "seated"] as const) : rand() < 0.5 ? "confirmed" : "scheduled";
        await tx.insert(s.appointments).values({ practiceId: P, patientId: p.id, operatoryId: op.id, providerId: provId, date, startMin: start, durationMin: dur, status, reason });
      };
      for (const [i, op] of hygOps.entries()) {
        for (let t = 8 * 60; t < 17 * 60; t += 60) {
          if (t === 12 * 60) continue; // lunch
          if (rand() < 0.8) await book(op, i === 0 ? hyg1.id : hyg2.id, t, 60, "Recall: exam, prophy");
        }
      }
      for (const [i, op] of dentistOps.entries()) {
        let t = 8 * 60;
        while (t < 17 * 60) {
          if (t === 12 * 60) { t += 60; continue; }
          const dur = pick([30, 60, 60, 90]);
          if (rand() < 0.7) await book(op, i === 0 ? dds1.id : dds2.id, t, dur, pick(["Composite", "Crown prep", "Crown seat", "Limited exam", "Root canal", "Extraction"]));
          t += dur;
        }
      }
    }

    await tx.insert(s.auditEvents).values({ practiceId: P, actor: "system", action: "seed", entity: "practice", entityId: P });
  });
}

/** Demo contact preferences, deterministic by chart number: most agreed to texts, some prefer email or a call. */
function demoContactPrefs(chartNo: number) {
  const k = chartNo % 10;
  return {
    textOk: k !== 3 && k !== 7,
    contactPref: k === 4 ? ("email" as const) : k === 7 ? ("phone" as const) : null,
    emailOk: k !== 9,
  };
}

/*
 * Demo staff — dev only (seedIfEmpty runs unless TOOTHFAIRY_SEED=0).
 * Everyone shares DEMO_PASSWORD. Never enable seeding in production; a fresh
 * production database goes through /setup to create the real owner instead.
 */
export const DEMO_PASSWORD = "demo-toothfairy-2026";

const DEMO_STAFF: { email: string; name: string; role: (typeof s.userRole.enumValues)[number]; providerAbbr?: string }[] = [
  { email: "owner@demo.test", name: "Elena Reyes", role: "owner", providerAbbr: "DDS1" },
  { email: "dentist@demo.test", name: "Sam Whitaker", role: "dentist", providerAbbr: "DDS2" },
  { email: "hygienist@demo.test", name: "Jordan Lee", role: "hygienist", providerAbbr: "HYG1" },
  { email: "frontdesk@demo.test", name: "Riley Front", role: "front_desk" },
  { email: "billing@demo.test", name: "Morgan Billing", role: "billing" },
];

export async function seedUsersIfEmpty(db: AnyDb): Promise<void> {
  const [{ n }] = await db.select({ n: count() }).from(s.users);
  if (n > 0) return;
  const [practice] = await db.select().from(s.practices).orderBy(asc(s.practices.id)).limit(1);
  if (!practice) return;
  const provs = await db.select().from(s.providers).where(eq(s.providers.practiceId, practice.id));
  const passwordHash = await hashPassword(DEMO_PASSWORD);
  await db.insert(s.users).values(
    DEMO_STAFF.map((u) => ({
      practiceId: practice.id,
      email: u.email,
      name: u.name,
      role: u.role,
      providerId: provs.find((p) => p.abbr === u.providerAbbr)?.id ?? null,
      passwordHash,
    })),
  );
}

/*
 * Demo extras added after the first seed. Idempotent: safe on every startup,
 * and fills in older demo databases without a reset. Dev only.
 */
export async function seedDemoExtras(db: AnyDb): Promise<void> {
  const [practice] = await db.select().from(s.practices).orderBy(asc(s.practices.id)).limit(1);
  if (!practice) return;
  const P = practice.id;
  await seedClinical(db, P, todayISO(practice.timezone));
  await seedRecall(db, P, todayISO(practice.timezone));
  await seedImaging(db, P, todayISO(practice.timezone));
  await seedForms(db, P, todayISO(practice.timezone));
  await seedProviderHours(db, P, todayISO(practice.timezone));
  await seedFollowup(db, P, todayISO(practice.timezone));
  await seedLabs(db, P, todayISO(practice.timezone));
  await seedRx(db, P, todayISO(practice.timezone));
  await seedReferrals(db, P, todayISO(practice.timezone));
  await seedDocuments(db, P, todayISO(practice.timezone));
  await seedProductionGoals(db, P);
  await seedReappointments(db, P, todayISO(practice.timezone));
  await seedTexting(db, P, todayISO(practice.timezone));
  await seedEmail(db, P);
  await seedTextToPay(db, P);
  await seedCollections(db, P, todayISO(practice.timezone));
  // online booking on, with the standard visit types (first time only)
  if (!practice.bookingSlug) {
    await ensureBookingDefaults(db, P);
    await db.update(s.practices).set({ bookingEnabled: true, bookingMessage: "New patients welcome! Bring your insurance card and a photo ID to your first visit." }).where(eq(s.practices.id, P));
  }

  // 0) billing office history: everything received before yesterday was deposited that day
  if (!practice.statementMessage) {
    await db.update(s.practices).set({ statementMessage: "Thank you for choosing Demo Family Dental. Questions about your bill? Call the office — we are happy to help." }).where(eq(s.practices.id, P));
  }
  const [anyDeposit] = await db.select({ id: s.deposits.id }).from(s.deposits).where(eq(s.deposits.practiceId, P)).limit(1);
  if (!anyDeposit) {
    const cutoff = addDays(todayISO(practice.timezone), -1);
    const old = await db
      .select()
      .from(s.payments)
      .where(and(eq(s.payments.practiceId, P), isNull(s.payments.depositId), isNull(s.payments.voidedAt), lt(s.payments.receivedOn, cutoff)));
    const byDay = new Map<string, typeof old>();
    for (const pay of old) byDay.set(pay.receivedOn, [...(byDay.get(pay.receivedOn) ?? []), pay]);
    for (const [day, list] of [...byDay.entries()].sort()) {
      const [d] = await db
        .insert(s.deposits)
        .values({ practiceId: P, depositedOn: day, totalCents: list.reduce((a, x) => a + x.amountCents, 0), itemCount: list.length, note: "Demo history" })
        .returning({ id: s.deposits.id });
      await db.update(s.payments).set({ depositId: d.id }).where(inArray(s.payments.id, list.map((x) => x.id)));
    }
  }

  // 1) a PPO fee schedule (~80% of UCR, rounded to $5) on the second carrier's plan
  const schedules = await db.select().from(s.feeSchedules).where(eq(s.feeSchedules.practiceId, P));
  if (!schedules.some((f) => f.name === "PPO (demo)") && practice.defaultFeeScheduleId) {
    const [ppo] = await db.insert(s.feeSchedules).values({ practiceId: P, name: "PPO (demo)" }).returning();
    const ucr = await db.select().from(s.fees).where(eq(s.fees.feeScheduleId, practice.defaultFeeScheduleId));
    if (ucr.length) {
      await db.insert(s.fees).values(
        ucr.map((f) => ({ feeScheduleId: ppo.id, procedureCodeId: f.procedureCodeId, amountCents: Math.round((f.amountCents * 0.8) / 500) * 500 })),
      );
    }
    const plans = await db.select().from(s.insurancePlans).where(eq(s.insurancePlans.practiceId, P)).orderBy(asc(s.insurancePlans.id));
    if (plans[1]) await db.update(s.insurancePlans).set({ feeScheduleId: ppo.id, planName: "PPO Plus" }).where(eq(s.insurancePlans.id, plans[1].id));
    if (plans[0]) await db.update(s.insurancePlans).set({ planName: "Premier" }).where(eq(s.insurancePlans.id, plans[0].id));
  }

  // 1b) billing identity + provider NPIs so demo claims pass the checker (fake but check-digit-valid)
  if (!practice.npi) {
    await db
      .update(s.practices)
      .set({ billingName: "Demo Family Dental LLC", taxId: "123456789", npi: npiFrom9("100000001"), address1: "100 Main St", city: "Springfield", state: "MD", zip: "21000", phone: "(555) 010-2000", submitterId: "DEMOSUB01" })
      .where(eq(s.practices.id, P));
    const provs = await db.select().from(s.providers).where(eq(s.providers.practiceId, P)).orderBy(asc(s.providers.id));
    for (const [i, pr] of provs.entries()) {
      if (!pr.npi) await db.update(s.providers).set({ npi: npiFrom9(String(200000001 + i)) }).where(eq(s.providers.id, pr.id));
    }
  }

  // 2) dependents covered under their guarantor's plan
  const pts = await db.select().from(s.patients).where(eq(s.patients.practiceId, P));
  const cov = await db.select().from(s.patientInsurance).where(eq(s.patientInsurance.practiceId, P));
  const covered = new Set(cov.map((c) => c.patientId));
  const today = todayISO(practice.timezone);
  for (const p of pts) {
    if (covered.has(p.id) || !p.guarantorId || p.guarantorId === p.id) continue;
    const g = cov.find((c) => c.patientId === p.guarantorId && c.ordinal === 1);
    if (!g) continue;
    const age = p.birthDate ? Number(today.slice(0, 4)) - Number(p.birthDate.slice(0, 4)) : 30;
    await db.insert(s.patientInsurance).values({
      practiceId: P,
      patientId: p.id,
      planId: g.planId,
      ordinal: 1,
      subscriberPatientId: p.guarantorId,
      subscriberMemberId: g.subscriberMemberId,
      relationship: age >= 18 ? "spouse" : "child",
    });
  }
}

// ---------------------------------------------------------------- clinical demo data

export const DEMO_NOTE_TEMPLATES: { name: string; category: string; body: string }[] = [
  {
    name: "Composite restoration",
    category: "Restorative",
    body: "Reviewed medical history: {{Medical history: no changes | updated, see chart}}.\nAnesthetic: {{Anesthetic: Lidocaine 2% 1:100k epi | Articaine 4% 1:100k epi | Mepivacaine 3% plain | None}}, {{Carpules}} carpule(s), {{Injection: infiltration | IANB | PSA | palatal}}.\nIsolation: {{Isolation: rubber dam | Isolite | cotton rolls}}. Caries removed, {{Liner: no liner | Vitrebond liner | Dycal}}, etch/bond, composite shade {{Shade}}.\nProcedures: {{procedures}}.\nOcclusion checked and adjusted. Patient tolerated procedure {{Tolerance: well | with some discomfort}}.\nNext visit: {{Next visit}}",
  },
  {
    name: "Adult prophy + periodic exam",
    category: "Hygiene",
    body: "Medical history reviewed, BP {{BP}}.\nProcedures: {{procedures}}.\nCalculus: {{Calculus: light | moderate | heavy}}. Bleeding: {{Bleeding: none | localized | generalized}}.\nOHI: {{OHI: brushing + flossing reviewed | Waterpik recommended | electric toothbrush recommended}}.\nDoctor exam findings: {{Findings}}.\nRecall: {{Recall: 6 months | 4 months | 3 months}}.",
  },
  {
    name: "Scaling & root planing",
    category: "Perio",
    body: "Quadrant(s): {{Quadrants: UR | UL | LR | LL | UR + LR | UL + LL}}.\nAnesthetic: {{Anesthetic: Lidocaine 2% 1:100k epi | Articaine 4% 1:100k epi | topical only}}, {{Carpules}} carpule(s).\nSRP with ultrasonic and hand instruments. {{Irrigation: no irrigation | chlorhexidine irrigation | Arestin placed}}.\nPost-op instructions given. Re-evaluate in {{Re-eval: 4 weeks | 6 weeks}}.",
  },
  {
    name: "Extraction",
    category: "Surgery",
    body: "Consent signed. Anesthetic: {{Anesthetic: Lidocaine 2% 1:100k epi | Articaine 4% 1:100k epi}}, {{Carpules}} carpule(s).\nProcedures: {{procedures}}.\nTechnique: {{Technique: simple elevation and forceps | sectioned | flap + bone removal}}. Hemostasis with {{Hemostasis: gauze pressure | Gelfoam + sutures | sutures}}.\nPost-op instructions given verbally and in writing. Rx: {{Rx: none | ibuprofen 600 mg | amoxicillin 500 mg}}.",
  },
  {
    name: "Limited exam (emergency)",
    category: "Exam",
    body: "Chief complaint: {{Chief complaint}}.\nPain: {{Pain: 0-3 | 4-6 | 7-10}}/10, {{Duration}}.\nTests: cold {{Cold: normal | lingering | none}}, percussion {{Percussion: normal | tender}}, palpation {{Palpation: normal | tender}}.\nRadiographs: {{Radiographs}}.\nDiagnosis: {{Diagnosis}}.\nPlan: {{Plan}}.",
  },
];

/** Deterministic demo perio data: a healthy mouth and one with active disease that worsens. */
function demoPerio(kind: "healthy" | "disease", later: boolean): PerioTeeth {
  // same base mouth for both exams; a separate sequence decides what got worse
  let x = kind === "healthy" ? 7 : 11;
  let y = 5;
  const rnd = () => (x = (x * 9301 + 49297) % 233280) / 233280;
  const worse = () => (y = (y * 9301 + 49297) % 233280) / 233280;
  const chart = emptyChart(["1", "16", "17", "32"], kind === "disease" ? ["19"] : []);
  for (const [tooth, t] of Object.entries(chart)) {
    if (t.missing) continue;
    const n = Number(tooth);
    const molar = [2, 3, 14, 15, 18, 19, 30, 31].includes(n);
    for (let i = 0; i < 6; i++) {
      const interproximal = i !== 1 && i !== 4;
      let pd = 1 + Math.round(rnd() * 2);
      if (kind === "disease" && molar && interproximal) pd += 2 + Math.round(rnd() * 2);
      const progressed = kind === "disease" && molar && interproximal && worse() < 0.45;
      const base = pd; // random draws below depend only on the base mouth
      if (later && progressed) pd += 2;
      t.pd[i] = Math.min(pd, 9);
      t.rec[i] = kind === "disease" && (molar || rnd() < 0.15) ? Math.round(rnd() * 2) : 0;
      t.bop[i] = kind === "healthy" ? rnd() < 0.04 : base >= 4 || progressed || rnd() < 0.15;
      t.plaque[i] = rnd() < (kind === "healthy" ? 0.08 : 0.35);
      t.sup[i] = later && progressed && pd >= 6;
    }
    if (kind === "disease" && molar) {
      const mobile = rnd() < 0.3 ? 1 : null; // always draw, so both exams stay in step
      t.mobility = later && n === 30 ? 2 : mobile;
      if (n === 30 || n === 3) t.furcation = { f: later ? 2 : 1 };
    }
  }
  return chart;
}

async function seedClinical(db: AnyDb, P: number, today: string) {
  const [tpl] = await db.select({ id: s.noteTemplates.id }).from(s.noteTemplates).where(eq(s.noteTemplates.practiceId, P)).limit(1);
  if (!tpl) await db.insert(s.noteTemplates).values(DEMO_NOTE_TEMPLATES.map((t) => ({ practiceId: P, ...t })));

  const [exam] = await db.select({ id: s.perioExams.id }).from(s.perioExams).where(eq(s.perioExams.practiceId, P)).limit(1);
  if (exam) return;
  const [hyg] = await db.select().from(s.users).where(and(eq(s.users.practiceId, P), eq(s.users.email, "hygienist@demo.test")));
  if (!hyg) return;
  const pats = await db.select().from(s.patients).where(eq(s.patients.practiceId, P)).orderBy(asc(s.patients.id)).limit(12);
  const adults = pats.filter((p) => p.birthDate && p.birthDate < addDays(today, -365 * 25));
  const cases: [(typeof pats)[number] | undefined, "healthy" | "disease"][] = [
    [adults[0], "healthy"],
    [adults[1], "disease"],
  ];
  const sixMonthsAgo = addDays(today, -182);
  const lastWeek = addDays(today, -7);
  for (const [p, kind] of cases) {
    if (!p) continue;
    for (const later of [false, true]) {
      const date = later ? lastWeek : sixMonthsAgo;
      await db.insert(s.perioExams).values({
        practiceId: P,
        patientId: p.id,
        examDate: date,
        providerId: hyg.providerId,
        teeth: demoPerio(kind, later),
        stage: kind === "healthy" ? "Health" : later ? "Stage III" : "Stage II",
        grade: kind === "healthy" ? null : "Grade B",
        notes: kind === "disease" ? (later ? "Molars worse than 6 months ago; #30 furcation II, mobility II. Discussed SRP." : "Localized pockets on molars.") : null,
        finalizedAt: new Date(`${date}T17:00:00Z`),
        finalizedBy: hyg.id,
        createdBy: hyg.id,
      });
    }
    const body =
      kind === "healthy"
        ? "Medical history reviewed, BP 118/76.\nProcedures: D1110 Prophylaxis, adult; D0120 Periodic exam.\nCalculus: light. Bleeding: none.\nOHI: brushing + flossing reviewed.\nDoctor exam findings: no new caries.\nRecall: 6 months."
        : "Medical history reviewed, BP 132/84.\nFull-mouth perio charting completed; molars 5-7 mm with bleeding, #30 furcation II.\nDiscussed diagnosis (Stage III, Grade B) and recommended 4-quadrant SRP. Patient agrees; scheduling.\nOHI: Waterpik recommended.";
    await db.insert(s.clinicalNotes).values({
      practiceId: P,
      patientId: p.id,
      noteDate: lastWeek,
      providerId: hyg.providerId,
      body,
      status: "signed",
      authorId: hyg.id,
      signedAt: new Date(`${lastWeek}T17:30:00Z`),
      signedBy: hyg.id,
      signedName: hyg.name,
      contentHash: createHash("sha256").update(body, "utf8").digest("hex"),
    });
  }
}

// ---------------------------------------------------------------- recall demo data

async function seedRecall(db: AnyDb, P: number, today: string) {
  await ensureRecallDefaults(db, P);
  const [any] = await db.select({ id: s.patientRecalls.id }).from(s.patientRecalls).where(eq(s.patientRecalls.practiceId, P)).limit(1);
  if (any) return;
  const pts = await db.select().from(s.patients).where(eq(s.patients.practiceId, P)).orderBy(asc(s.patients.id));
  // older demo databases predate contact preferences
  if (!pts.some((p) => p.textOk)) {
    for (const p of pts) await db.update(s.patients).set(demoContactPrefs(Number(p.chartNo))).where(eq(s.patients.id, p.id));
  }
  await syncRecalls(db, P, pts.map((p) => p.id), today);
  // recall visits already on the books count as booked for the cleaning recall
  const [cleaning] = await db.select().from(s.recallTypes).where(and(eq(s.recallTypes.practiceId, P), eq(s.recallTypes.name, "Cleaning & exam")));
  if (cleaning) {
    const hyg = await db
      .select({ id: s.appointments.id, patientId: s.appointments.patientId, reason: s.appointments.reason })
      .from(s.appointments)
      .where(and(eq(s.appointments.practiceId, P), isNull(s.appointments.recallTypeId)));
    const onCleaning = new Set((await db.select({ patientId: s.patientRecalls.patientId }).from(s.patientRecalls).where(and(eq(s.patientRecalls.recallTypeId, cleaning.id), eq(s.patientRecalls.active, true)))).map((r) => r.patientId));
    const ids = hyg.filter((a) => a.reason?.startsWith("Recall") && onCleaning.has(a.patientId)).map((a) => a.id);
    if (ids.length) await db.update(s.appointments).set({ recallTypeId: cleaning.id }).where(inArray(s.appointments.id, ids));
  }
  // a little contact history on the most overdue patients, so the recall list has something to show
  const [front] = await db.select().from(s.users).where(and(eq(s.users.practiceId, P), eq(s.users.email, "frontdesk@demo.test")));
  if (front && cleaning) {
    const due = await db.execute(sql`
      select pr.patient_id from patient_recalls pr
      where pr.recall_type_id = ${cleaning.id} and pr.active
        and (select max(ce.completed_on) from chart_entries ce join procedure_codes pc on pc.id = ce.procedure_code_id
             where ce.patient_id = pr.patient_id and ce.status = 'completed' and pc.code in ('D1110','D1120')) < ${addDays(today, -300)}
      order by pr.patient_id limit 3`);
    for (const [i, r] of (due.rows as { patient_id: number }[]).entries()) {
      await db.insert(s.communications).values({
        practiceId: P,
        patientId: r.patient_id,
        channel: "phone",
        purpose: "manual",
        status: "logged",
        outcome: i === 1 ? "no_answer" : "left_message",
        recallTypeId: cleaning.id,
        body: i === 0 ? "Asked them to call back to book their cleaning." : null,
        createdBy: front.id,
        createdAt: new Date(`${addDays(today, -12 + i * 3)}T15:30:00Z`),
      });
    }
  }
}

// ---------------------------------------------------------------- imaging demo data

/** Synthetic X-rays (drawn, not real) for the two perio demo patients. Skipped in tests. */
async function seedImaging(db: AnyDb, P: number, today: string) {
  if (process.env.NODE_ENV === "test") return;
  const [any] = await db.select({ id: s.images.id }).from(s.images).where(eq(s.images.practiceId, P)).limit(1);
  if (any) return;
  const [hyg] = await db.select().from(s.users).where(and(eq(s.users.practiceId, P), eq(s.users.email, "hygienist@demo.test")));
  if (!hyg) return;
  const pats = await db.select().from(s.patients).where(eq(s.patients.practiceId, P)).orderBy(asc(s.patients.id)).limit(12);
  const adults = pats.filter((p) => p.birthDate && p.birthDate < addDays(today, -365 * 25));
  const disease = adults[1];
  const healthy = adults[0];
  const base = { practiceId: P, source: "demo", createdBy: hyg.id, today };
  let seed = 101;
  const series = async (patientId: number, template: string, takenOn: string) => {
    const [m] = await db.insert(s.imageMounts).values({ practiceId: P, patientId, template, takenOn, createdBy: hyg.id }).returning({ id: s.imageMounts.id });
    for (const slot of MOUNT_TEMPLATES[template].slots) {
      const bytes = await demoFilm(slot.teeth.map(Number), slot.kind === "bitewing" ? "bitewing" : "periapical", seed++);
      await storeImage(db, { ...base, patientId, bytes: new Uint8Array(bytes), mountId: m.id, slot: slot.key });
    }
  };
  if (disease) {
    await series(disease.id, "bw4", addDays(today, -182));
    await series(disease.id, "fmx18", addDays(today, -7));
    await storeImage(db, { ...base, patientId: disease.id, bytes: new Uint8Array(await demoPano(seed++)), kind: "pano", takenOn: addDays(today, -7), description: "Demo image (drawn, not a real radiograph)" });
  }
  if (healthy) await series(healthy.id, "bw4", addDays(today, -7));
}

// ---------------------------------------------------------------- provider schedules demo data

/**
 * Usual chairs, a few personal schedules and some time off. First run only
 * (skipped once any provider has a usual chair).
 */
async function seedProviderHours(db: AnyDb, P: number, today: string) {
  const provs = await db.select().from(s.providers).where(eq(s.providers.practiceId, P));
  if (!provs.length || provs.some((p) => p.defaultOperatoryId != null)) return;
  const ops = await db.select().from(s.operatories).where(eq(s.operatories.practiceId, P));
  const op = (name: string) => ops.find((o) => o.name === name)?.id ?? null;
  const by = (abbr: string) => provs.find((p) => p.abbr === abbr);
  for (const [abbr, chair] of [["DDS1", "Op 1"], ["DDS2", "Op 2"], ["HYG1", "Hyg 1"], ["HYG2", "Hyg 2"]] as const) {
    const p = by(abbr);
    if (p) await db.update(s.providers).set({ defaultOperatoryId: op(chair) }).where(eq(s.providers.id, p.id));
  }
  const day = [{ start: 480, end: 720 }, { start: 780, end: 1020 }];
  const future = await db.select({ providerId: s.appointments.providerId, date: s.appointments.date, startMin: s.appointments.startMin }).from(s.appointments).where(and(eq(s.appointments.practiceId, P), gte(s.appointments.date, today))).orderBy(asc(s.appointments.date), asc(s.appointments.startMin));
  const bookedOn = (id: number, dow: number) => future.some((a) => a.providerId === id && new Date(a.date + "T12:00:00Z").getUTCDay() === dow);
  // Dr. Whitaker: Monday to Thursday (Fridays off) unless already booked on a Friday
  const dds2 = by("DDS2");
  if (dds2 && !bookedOn(dds2.id, 5)) await db.update(s.providers).set({ hours: { "0": [], "1": day, "2": day, "3": day, "4": day, "5": [], "6": [] } }).where(eq(s.providers.id, dds2.id));
  const hyg2 = by("HYG2");
  // time off: a vacation, a course, and one that clashes with a booked visit (shows the warning)
  const weekday = (from: number) => {
    let d = addDays(today, from);
    while ([0, 6].includes(new Date(d + "T12:00:00Z").getUTCDay())) d = addDays(d, 1);
    return d;
  };
  const rows: (typeof s.providerTimeOff.$inferInsert)[] = [];
  if (hyg2) rows.push({ practiceId: P, providerId: hyg2.id, startDate: weekday(15), endDate: addDays(weekday(15), 4), reason: "Vacation" });
  const dds1 = by("DDS1");
  if (dds1) rows.push({ practiceId: P, providerId: dds1.id, startDate: weekday(10), endDate: weekday(10), startMin: 780, endMin: 1020, reason: "CE course" });
  const hyg1 = by("HYG1");
  const clash = hyg1 && future.find((a) => a.providerId === hyg1.id && a.date > today && a.startMin >= 840);
  if (hyg1 && clash) rows.push({ practiceId: P, providerId: hyg1.id, startDate: clash.date, endDate: clash.date, startMin: clash.startMin, endMin: clash.startMin + 60, reason: "Doctor's appointment" });
  if (rows.length) await db.insert(s.providerTimeOff).values(rows);
}

// ---------------------------------------------------------------- follow-up lists demo data

/**
 * Some planned treatment booked onto visits (the rest shows as unscheduled),
 * and a few patients on the ASAP list. First run only (skipped once anyone is
 * on the ASAP list).
 */
async function seedFollowup(db: AnyDb, P: number, today: string) {
  const [already] = await db.select({ id: s.appointments.id }).from(s.appointments).where(and(eq(s.appointments.practiceId, P), eq(s.appointments.asap, true))).limit(1);
  if (already) return;
  const provs = await db.select().from(s.providers).where(eq(s.providers.practiceId, P));
  const ops = await db.select().from(s.operatories).where(eq(s.operatories.practiceId, P));
  const dds1 = provs.find((p) => p.abbr === "DDS1");
  const hyg1 = provs.find((p) => p.abbr === "HYG1");
  const op1 = ops.find((o) => o.name === "Op 1");
  const hyg = ops.find((o) => o.name === "Hyg 1");
  if (!dds1 || !hyg1 || !op1 || !hyg) return;
  const weekday = (from: number) => {
    let d = addDays(today, from);
    while ([0, 6].includes(new Date(d + "T12:00:00Z").getUTCDay())) d = addDays(d, 1);
    return d;
  };
  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

  const planned = await db
    .select({ id: s.chartEntries.id, patientId: s.chartEntries.patientId, phase: s.chartEntries.phase, tooth: s.chartEntries.tooth, surfaces: s.chartEntries.surfaces, abbr: s.procedureCodes.abbr, minutes: s.procedureCodes.defaultMinutes })
    .from(s.chartEntries)
    .innerJoin(s.procedureCodes, eq(s.procedureCodes.id, s.chartEntries.procedureCodeId))
    .where(and(eq(s.chartEntries.practiceId, P), eq(s.chartEntries.status, "planned"), isNull(s.chartEntries.appointmentId)))
    .orderBy(asc(s.chartEntries.patientId), asc(s.chartEntries.phase), asc(s.chartEntries.id));
  // planned at different times over the last months, so "how long ago" means something
  for (const e of planned) await db.update(s.chartEntries).set({ createdAt: daysAgo(5 + ((e.id * 37) % 200)) }).where(eq(s.chartEntries.id, e.id));
  type Item = (typeof planned)[number];
  const byPatient = new Map<number, Item[]>();
  for (const e of planned) byPatient.set(e.patientId, [...(byPatient.get(e.patientId) ?? []), e]);
  const firstPhase = (list: Item[]) => list.filter((e) => e.phase === list[0].phase);
  const reason = (list: Item[]) => list.map((e) => `${e.surfaces ? `${e.surfaces} ` : ""}${e.abbr}${e.tooth ? ` #${e.tooth}` : ""}`).join(", ");

  // 1) two patients have their first phase booked on an existing visit with their dentist
  const future = await db
    .select()
    .from(s.appointments)
    .where(and(eq(s.appointments.practiceId, P), gte(s.appointments.date, addDays(today, 1)), inArray(s.appointments.status, ["scheduled", "confirmed"])));
  let attached = 0;
  for (const pid of [...byPatient.keys()]) {
    if (attached >= 2) break;
    const visit = future.find((a) => a.patientId === pid && a.operatoryId !== hyg.id && provs.find((p) => p.id === a.providerId)?.kind === "dentist");
    if (!visit) continue;
    const items = firstPhase(byPatient.get(pid)!);
    await db.update(s.chartEntries).set({ appointmentId: visit.id, providerId: visit.providerId }).where(inArray(s.chartEntries.id, items.map((e) => e.id)));
    await db.update(s.appointments).set({ reason: reason(items) }).where(eq(s.appointments.id, visit.id));
    byPatient.delete(pid);
    attached++;
  }

  // 2) a crown patient booked in about three weeks who'd come sooner, afternoons only
  const crownPid = [...byPatient.keys()].find((pid) => byPatient.get(pid)!.some((e) => /crown/i.test(e.abbr))) ?? [...byPatient.keys()][0];
  if (crownPid) {
    const items = firstPhase(byPatient.get(crownPid)!);
    const mins = Math.min(120, Math.max(30, Math.ceil(items.reduce((t, e) => t + e.minutes, 0) / 30) * 30));
    const [a] = await db
      .insert(s.appointments)
      .values({ practiceId: P, patientId: crownPid, operatoryId: op1.id, providerId: dds1.id, date: weekday(17), startMin: 600, durationMin: mins, status: "scheduled", reason: reason(items), asap: true, asapSince: daysAgo(12), asapPrefs: { fromMin: 780 }, asapNote: "Works mornings; can leave after lunch" })
      .returning();
    await db.update(s.chartEntries).set({ appointmentId: a.id, providerId: dds1.id }).where(inArray(s.chartEntries.id, items.map((e) => e.id)));
  }

  // 3) a cleaning in a few weeks (Mon/Wed/Fri only), and a visit later this week (any time)
  const booked = new Set(future.map((a) => a.patientId));
  const actives = await db.select({ id: s.patients.id }).from(s.patients).where(and(eq(s.patients.practiceId, P), eq(s.patients.status, "active"))).orderBy(asc(s.patients.id));
  const cleaner = actives.reverse().find((p) => !booked.has(p.id) && p.id !== crownPid);
  if (cleaner) {
    await db.insert(s.appointments).values({ practiceId: P, patientId: cleaner.id, operatoryId: hyg.id, providerId: hyg1.id, date: weekday(20), startMin: 540, durationMin: 60, status: "scheduled", reason: "Recall: exam, prophy", asap: true, asapSince: daysAgo(5), asapPrefs: { days: [1, 3, 5] } });
  }
  const late = future.filter((a) => a.date >= weekday(3) && a.operatoryId !== hyg.id).sort((a, b) => b.date.localeCompare(a.date))[0];
  if (late) await db.update(s.appointments).set({ asap: true, asapSince: daysAgo(2), asapNote: "Tooth is sore, call anytime" }).where(eq(s.appointments.id, late.id));
}

// ---------------------------------------------------------------- lab cases demo data

/**
 * Three labs and a spread of cases: one due back after its seat visit, one
 * overdue, one back and waiting for a seat visit, one written up but not sent,
 * one on track, and some seated history (with a remake).
 */
async function seedLabs(db: AnyDb, P: number, today: string) {
  const [already] = await db.select({ id: s.labs.id }).from(s.labs).where(eq(s.labs.practiceId, P)).limit(1);
  if (already) return;
  const provs = await db.select().from(s.providers).where(eq(s.providers.practiceId, P));
  const ops = await db.select().from(s.operatories).where(eq(s.operatories.practiceId, P));
  const dds1 = provs.find((p) => p.abbr === "DDS1");
  const hyg = ops.find((o) => o.name === "Hyg 1");
  const [crown] = await db.select().from(s.procedureCodes).where(and(eq(s.procedureCodes.practiceId, P), eq(s.procedureCodes.code, "D2740")));
  const [guard] = await db.select().from(s.procedureCodes).where(and(eq(s.procedureCodes.practiceId, P), eq(s.procedureCodes.code, "D9944")));
  const [loc] = await db.select({ closed: s.locations.closedDates }).from(s.locations).where(eq(s.locations.practiceId, P)).limit(1);
  if (!dds1 || !crown || !guard) return;
  const closed = loc?.closed ?? [];
  const ago = (n: number) => subtractWorkingDays(today, n, closed);

  const [brightline, harbor, northgate] = await db
    .insert(s.labs)
    .values([
      { practiceId: P, name: "Brightline Dental Lab", contact: "Marisol Diaz", phone: "(919) 555-0142", email: "cases@brightline.example", address: "410 Foundry St, Durham, NC 27701", accountNo: "TF-2231", turnaroundDays: 7, turnarounds: { D9944: 5 }, notes: "Courier picks up Mon/Wed/Fri at 3 PM. Rush (3 days) +$45." },
      { practiceId: P, name: "Harbor Ceramics Studio", contact: "Ken Watanabe", phone: "(919) 555-0177", email: "ken@harborceramics.example", address: "88 Wharf Rd, Raleigh, NC 27603", accountNo: "4471", turnaroundDays: 8, turnarounds: {}, notes: "Anterior esthetic cases; send photos with a shade tab." },
      { practiceId: P, name: "Northgate Denture Lab", contact: "Front desk", phone: "(919) 555-0190", address: "1200 Northgate Blvd, Cary, NC 27511", turnaroundDays: 12, turnarounds: { D9944: 7 }, notes: "Dentures, partials and guards. Ships UPS." },
    ])
    .returning();
  await db.insert(s.labs).values({ practiceId: P, name: "Old Mill Dental Lab", phone: "(919) 555-0103", turnaroundDays: 10, active: false, notes: "Closed in 2025; kept for old cases." });

  // patients: those with a dentist visit coming up (for seat visits), and others without
  const upcoming = await db
    .select()
    .from(s.appointments)
    .where(and(eq(s.appointments.practiceId, P), gte(s.appointments.date, addDays(today, 2)), inArray(s.appointments.status, ["scheduled", "confirmed"])))
    .orderBy(asc(s.appointments.date), asc(s.appointments.startMin));
  const dentistVisits = upcoming.filter((a) => a.operatoryId !== hyg?.id && provs.find((p) => p.id === a.providerId)?.kind === "dentist");
  const used = new Set<number>();
  const visitWithin = (minDays: number, maxDays: number) => {
    const v = dentistVisits.find((a) => !used.has(a.patientId) && a.date >= addDays(today, minDays) && a.date <= addDays(today, maxDays));
    if (v) used.add(v.patientId);
    return v ?? null;
  };
  const actives = await db.select({ id: s.patients.id }).from(s.patients).where(and(eq(s.patients.practiceId, P), eq(s.patients.status, "active"))).orderBy(asc(s.patients.id));
  const booked = new Set(upcoming.map((a) => a.patientId));
  const unbooked = () => {
    const p = actives.find((x) => !booked.has(x.id) && !used.has(x.id));
    if (p) used.add(p.id);
    return p?.id ?? null;
  };
  /** An accepted plan with a crown (or guard) on it, optionally booked on a visit. */
  const plan = async (patientId: number, code: typeof crown, tooth: string | null, visit: { id: number; providerId: number } | null) => {
    const apptId = visit?.id ?? null;
    const providerId = visit?.providerId ?? dds1.id;
    const [tp] = await db.insert(s.treatmentPlans).values({ practiceId: P, patientId, name: code.id === crown.id ? "Crown" : "Night guard", status: "accepted", decidedAt: new Date() }).returning();
    const [e] = await db
      .insert(s.chartEntries)
      .values({ practiceId: P, patientId, procedureCodeId: code.id, tooth, area: tooth ? null : "U", status: "planned", providerId, treatmentPlanId: tp.id, appointmentId: apptId, feeCents: code.id === crown.id ? 125000 : 55000 })
      .returning();
    if (apptId) await db.update(s.appointments).set({ reason: code.id === crown.id ? `Seat crown #${tooth}` : "Deliver night guard" }).where(eq(s.appointments.id, apptId));
    return e.id;
  };
  const cases: number[] = [];
  const mk = async (patientId: number, labId: number, entryIds: number[], description: string, rx: { shade?: string; material?: string; enclosures?: string[]; instructions?: string }, sentOn: string | null, dueOn?: string, providerId = dds1.id) => {
    const id = await createLabCase(db, P, null, { patientId, labId, providerId, entryIds, description, ...rx, sentOn, dueOn }, today);
    cases.push(id);
    return id;
  };
  const crownRx = (shade: string) => ({ shade, material: "Zirconia", enclosures: ["Digital scan", "Bite registration"], instructions: "Light occlusal contact. Contacts firm, floss should snap through." });

  // 1) at the lab, but due back the day after the seat visit
  const v1 = visitWithin(3, 8);
  if (v1) {
    const e = await plan(v1.patientId, crown, "19", v1);
    await mk(v1.patientId, brightline.id, [e], "Zirconia crown #19", crownRx("A2"), ago(5), addWorkingDays(v1.date, 1, closed), v1.providerId);
  }
  // 2) overdue: sent ten working days ago, seven-day turnaround
  const p2 = unbooked();
  if (p2) {
    const e = await plan(p2, crown, "14", null);
    await mk(p2, brightline.id, [e], "Zirconia crown #14", crownRx("A3"), ago(10));
  }
  // 3) back from the lab, nobody has booked the seat visit
  const p3 = unbooked();
  if (p3) {
    const e = await plan(p3, crown, "30", null);
    const id = await mk(p3, harbor.id, [e], "Lithium disilicate crown #30", { shade: "B1", material: "Lithium disilicate (e.max)", enclosures: ["Digital scan", "Photos", "Shade tab"], instructions: "Match #29 incisal translucency." }, ago(9));
    await markReceived(db, P, null, id, { receivedOn: ago(1), note: "Fit on model good, shade matches tab", costCents: 18500, invoiceNo: "HC-10982" }, today);
  }
  // 4) written up after the impression, not sent yet, guard delivery booked next week
  const v4 = visitWithin(5, 12);
  if (v4) {
    const e = await plan(v4.patientId, guard, null, v4);
    await mk(v4.patientId, northgate.id, [e], "Hard night guard, upper", { material: "Hard/soft guard", enclosures: ["Upper impression", "Lower impression", "Bite registration"], instructions: "2 mm thickness, flat plane, canine guidance." }, null, undefined, v4.providerId);
  }
  // 5) on track: sent two days ago (with the seat visit after it's due when the schedule has one that far out)
  const v5 = visitWithin(12, 40);
  const p5 = v5?.patientId ?? unbooked();
  if (p5) {
    const e = await plan(p5, crown, "3", v5);
    await mk(p5, brightline.id, [e], "Zirconia crown #3", crownRx("A2"), ago(2), undefined, v5?.providerId);
  }
  // 6) history: seated cases with lab bills, one sent back for a remake first
  const history = actives.filter((x) => !used.has(x.id)).slice(-3).map((x) => x.id);
  const done = async (patientId: number, labId: number, description: string, sentAgo: number, backAgo: number, seatAgo: number, costCents: number, rx: Parameters<typeof mk>[4]) => {
    const id = await mk(patientId, labId, [], description, rx, ago(sentAgo));
    await markReceived(db, P, null, id, { receivedOn: ago(backAgo), note: "Checked, fits", costCents, invoiceNo: `INV-${4000 + id}` }, today);
    await markSeated(db, P, null, id, ago(seatAgo), today);
    return id;
  };
  if (history.length === 3) {
    await done(history[0], brightline.id, "Zirconia crown #31", 40, 33, 30, 16500, crownRx("A3.5"));
    await done(history[1], northgate.id, "Hard night guard, lower", 30, 24, 22, 9500, { material: "Hard/soft guard", enclosures: ["Lower impression", "Bite registration"] });
    const first = await mk(history[2], harbor.id, [], "Lithium disilicate crown #8", { shade: "A1", material: "Lithium disilicate (e.max)", enclosures: ["Digital scan", "Photos"] }, ago(28));
    await markReceived(db, P, null, first, { receivedOn: ago(20), note: "Open contact distal", costCents: 19500, invoiceNo: "HC-10811" }, today);
    const redo = await remakeCase(db, P, null, first, "Open contact on the distal; please close", ago(19));
    cases.push(redo);
    await markSent(db, P, null, redo, { sentOn: ago(19) }, today);
    await markReceived(db, P, null, redo, { receivedOn: ago(13), note: "Contact good now" }, today);
    await markSeated(db, P, null, redo, ago(11), today);
  }

  // backdate the history so the timeline reads like it happened
  const rows = await db.select().from(s.labCases).where(inArray(s.labCases.id, cases));
  for (const c of rows) {
    const written = c.sentOn ?? ago(1);
    await db.update(s.labCases).set({ createdAt: new Date(`${written}T14:00:00Z`) }).where(eq(s.labCases.id, c.id));
    const when: Record<string, string | null> = { created: written, sent: c.sentOn, received: c.receivedOn, seated: c.seatedOn, cancelled: c.cancelledOn, remake: c.cancelledOn ?? c.receivedOn };
    const evs = await db.select().from(s.labCaseEvents).where(eq(s.labCaseEvents.labCaseId, c.id));
    for (const e of evs) {
      const d = when[e.kind];
      if (d) await db.update(s.labCaseEvents).set({ createdAt: new Date(`${d}T${e.kind === "created" ? "14" : e.kind === "sent" ? "15" : "16"}:00:00Z`) }).where(eq(s.labCaseEvents.id, e.id));
    }
  }
}

// ---------------------------------------------------------------- prescriptions demo data

/** DEA numbers and licenses for the demo dentists, the starting Rx list, and a few prescriptions written lately. */
async function seedRx(db: AnyDb, P: number, today: string) {
  await ensureRxDefaults(db, P);
  const provs = await db.select().from(s.providers).where(eq(s.providers.practiceId, P));
  const demoIds: Record<string, { dea: string; license: string }> = { DDS1: { dea: "BR1234563", license: "NC-DDS 7781" }, DDS2: { dea: "BW2468139", license: "NC-DDS 8120" } };
  for (const p of provs) {
    const d = demoIds[p.abbr];
    if (d && !p.dea) await db.update(s.providers).set(d).where(eq(s.providers.id, p.id));
  }
  const [any] = await db.select({ id: s.prescriptions.id }).from(s.prescriptions).where(eq(s.prescriptions.practiceId, P)).limit(1);
  if (any) return;
  const dds1 = provs.find((p) => p.abbr === "DDS1");
  const dds2 = provs.find((p) => p.abbr === "DDS2");
  if (!dds1 || !dds2) return;
  const tpl = await db.select().from(s.rxTemplates).where(eq(s.rxTemplates.practiceId, P));
  const pick = (drug: string, strength?: string) => tpl.find((t) => t.drug === drug && (!strength || t.strength === strength) && t.category !== "Premedication") ?? tpl.find((t) => t.drug === drug);
  const pts = await db.select().from(s.patients).where(and(eq(s.patients.practiceId, P), eq(s.patients.status, "active"))).orderBy(asc(s.patients.id));
  const adult = (p: (typeof pts)[number]) => !p.birthDate || p.birthDate < addDays(today, -365 * 18);
  const used = new Set<number>();
  const find = (ok: (p: (typeof pts)[number]) => boolean) => {
    const p = pts.find((x) => !used.has(x.id) && adult(x) && ok(x));
    if (p) used.add(p.id);
    return p;
  };
  const write = async (patient: (typeof pts)[number] | undefined, t: (typeof tpl)[number] | undefined, prov: typeof dds1, daysAgo: number) => {
    if (!patient || !t) return null;
    const input = { patientId: patient.id, providerId: prov.id, templateId: t.id, drug: t.drug, strength: t.strength, form: t.form, quantity: t.quantity, sig: t.sig, refills: t.refills, schedule: t.schedule, dispenseAsWritten: t.dispenseAsWritten, note: t.note };
    const day = addDays(today, -daysAgo);
    const warns = (await reviewRx(db, P, input, day)).filter((i) => i.level === "warn").map((i) => i.text);
    const r = await writeRx(db, P, null, input, warns, day);
    if (!("id" in r)) return null;
    await db.update(s.prescriptions).set({ printCount: 1, createdAt: new Date(`${day}T15:00:00Z`) }).where(eq(s.prescriptions.id, r.id));
    return r.id;
  };
  const noAllergy = (p: (typeof pts)[number]) => !p.allergies;
  const extraction = find(noAllergy);
  await write(extraction, pick("Amoxicillin", "500 mg"), dds1, 40);
  await write(extraction, pick("Ibuprofen", "600 mg"), dds1, 40);
  await write(find((p) => noAllergy(p) && !p.medicalAlerts), pick("Acetaminophen/Codeine"), dds2, 20);
  await write(find((p) => /penicillin/i.test(p.allergies ?? "")), pick("Clindamycin"), dds1, 10);
  await write(find(noAllergy), pick("Chlorhexidine gluconate"), dds2, 5);
  const premed = find((p) => /premedicate/i.test(p.medicalAlerts ?? "") && !/penicillin/i.test(p.allergies ?? ""));
  await write(premed, tpl.find((t) => t.category === "Premedication" && t.drug === "Amoxicillin"), dds1, 3);
  const wrong = await write(find(noAllergy), pick("Ibuprofen", "800 mg"), dds2, 2);
  if (wrong) await db.update(s.prescriptions).set({ voidedAt: new Date(`${addDays(today, -2)}T16:00:00Z`), voidReason: "Wrong strength; rewritten as 600 mg" }).where(eq(s.prescriptions.id, wrong));
}

// ---------------------------------------------------------------- referrals demo data

/**
 * Specialists, where each demo patient came from (join dates spread over the
 * last 18 months), and referrals out in every state.
 */
async function seedReferrals(db: AnyDb, P: number, today: string) {
  const [already] = await db.select({ id: s.referralContacts.id }).from(s.referralContacts).where(eq(s.referralContacts.practiceId, P)).limit(1);
  if (already) return;
  const [endo, surgeon, perio, ortho, physician] = await db
    .insert(s.referralContacts)
    .values([
      { practiceId: P, name: "Dr. Priya Shah", practiceName: "Triangle Endodontics", specialty: "endodontist", phone: "(919) 555-0210", fax: "(919) 555-0211", address: "220 Medical Pkwy, Suite 3, Springfield, MD 21000", notes: "Usually sees urgent cases within 48 hours." },
      { practiceId: P, name: "Dr. Marcus Bell", practiceName: "Oak Ridge Oral Surgery", specialty: "oral_surgeon", phone: "(919) 555-0230", fax: "(919) 555-0231", address: "18 Oak Ridge Rd, Springfield, MD 21000", notes: "IV sedation available. Send pano." },
      { practiceId: P, name: "Dr. Lena Ortiz", practiceName: "Springfield Periodontics", specialty: "periodontist", phone: "(919) 555-0250", address: "5 Elm St, Springfield, MD 21000" },
      { practiceId: P, name: "Dr. Aaron Cho", practiceName: "Cho Orthodontics", specialty: "orthodontist", phone: "(919) 555-0270", address: "900 Market St, Springfield, MD 21000", notes: "Free consults for children 7+." },
      { practiceId: P, name: "Dr. Tom Hayes", practiceName: "Hayes Family Medicine", specialty: "physician", phone: "(919) 555-0290" },
    ])
    .returning();

  // where patients came from; join dates spread back over 18 months (oldest chart numbers first)
  const pts = await db.select().from(s.patients).where(eq(s.patients.practiceId, P)).orderBy(asc(s.patients.id));
  const span = 540;
  const sources = ["Insurance directory", "Google / search", "Website", "Social media", "Signage / walk-in", "Google / search", "Insurance directory"];
  for (const [i, p] of pts.entries()) {
    const daysAgo = Math.round(span - (i * span) / Math.max(1, pts.length - 1)) + 1;
    const joined = new Date(Date.parse(`${addDays(today, -daysAgo)}T15:00:00Z`));
    const roll = (p.id * 37) % 100;
    // an earlier patient from another family (a relative "referring" family doesn't make a useful demo)
    const family = p.guarantorId ?? p.id;
    const earlier = pts.slice(0, i).filter((x) => (!x.guarantorId || x.guarantorId === x.id) && x.id !== family);
    const set: Partial<typeof s.patients.$inferInsert> = { createdAt: joined };
    if (p.referralSource || p.referredByPatientId) {
      // keep anything already recorded (online bookings)
    } else if (roll < 28 && earlier.length) {
      const by = earlier[(p.id * 7) % earlier.length];
      Object.assign(set, { referralSource: "Patient", referredByPatientId: by.id, referralThankedOn: roll < 14 ? addDays(today, -Math.max(1, daysAgo - 10)) : null });
    } else if (roll < 36) {
      Object.assign(set, { referralSource: "Doctor", referredByContactId: roll < 32 ? physician.id : ortho.id, referralThankedOn: roll < 33 ? addDays(today, -Math.max(1, daysAgo - 7)) : null });
    } else if (roll < 88) {
      Object.assign(set, { referralSource: sources[p.id % sources.length] });
    }
    await db.update(s.patients).set(set).where(eq(s.patients.id, p.id));
  }

  // referrals out
  const dds = await db.select().from(s.providers).where(and(eq(s.providers.practiceId, P), eq(s.providers.kind, "dentist"))).orderBy(asc(s.providers.id));
  const adults = pts.filter((p) => !p.birthDate || p.birthDate < addDays(today, -365 * 18)).slice(2);
  const kids = pts.filter((p) => p.birthDate && p.birthDate > addDays(today, -365 * 15));
  const mk = async (patient: (typeof pts)[number] | undefined, v: Omit<NewReferral, "patientId" | "providerId" | "enclosures"> & { enclosures?: string[] }, after?: Partial<typeof s.referrals.$inferInsert>) => {
    if (!patient) return;
    const id = await createReferral(db, P, null, { patientId: patient.id, providerId: dds[patient.id % dds.length]?.id ?? null, enclosures: ["Radiographs"], ...v }, today);
    await db.update(s.referrals).set({ createdAt: new Date(`${v.sentOn}T15:00:00Z`), ...(after ?? {}) }).where(eq(s.referrals.id, id));
  };
  await mk(adults[0], { contactId: endo.id, reason: "Evaluate #19 for root canal: deep caries, lingering pain to cold, tender to percussion", teeth: "19", urgency: "urgent", sentOn: addDays(today, -4), enclosures: ["Radiographs", "Medical history"] });
  await mk(adults[1], { contactId: perio.id, reason: "Generalized 5–7 mm pockets with bleeding; evaluate for SRP vs surgery", teeth: null, urgency: "routine", sentOn: addDays(today, -21), enclosures: ["Radiographs", "Perio chart"] });
  await mk(adults[2], { contactId: surgeon.id, reason: "Extract #1, #16, #17, #32 (partially impacted third molars)", teeth: "1, 16, 17, 32", urgency: "routine", sentOn: addDays(today, -12), enclosures: ["Pano / CBCT"] }, { status: "scheduled", visitOn: addDays(today, 6) });
  await mk(adults[3], { contactId: endo.id, reason: "Retreat #8: periapical lesion on old root canal", teeth: "8", urgency: "soon", sentOn: addDays(today, -30), enclosures: ["Radiographs", "Photos"] }, { status: "scheduled", visitOn: addDays(today, -12) });
  await mk(adults[4], { contactId: surgeon.id, reason: "Extract #30 (non-restorable) and evaluate for implant", teeth: "30", urgency: "soon", sentOn: addDays(today, -45), enclosures: ["Radiographs", "Pano / CBCT"] }, { status: "completed", visitOn: addDays(today, -35), completedOn: addDays(today, -33), report: "#30 extracted with socket graft. Implant placement planned in 4 months." });
  await mk(adults[5], { contactId: perio.id, reason: "Recession #24–25; evaluate for gum graft", teeth: "24, 25", urgency: "routine", sentOn: addDays(today, -60) }, { status: "declined", declinedReason: "Patient wants to wait; will monitor at recall." });
  await mk(kids[0] ?? adults[6], { contactId: ortho.id, reason: "Crowding and crossbite; orthodontic consult", teeth: null, urgency: "routine", sentOn: addDays(today, -5), enclosures: ["Pano / CBCT", "Photos"] });
}

// ---------------------------------------------------------------- production goals demo data

/** Daily goals for the demo providers, and recall visit values that include the exam. Only where nothing is set. */
// ---------------------------------------------------------------- hygiene reappointment demo data

/**
 * Most recent hygiene patients get their next cleaning about six months out,
 * mostly booked on the day of the visit, some a few days later, a couple
 * booked and then cancelled, and the rest never booked. First run only.
 */
async function seedReappointments(db: AnyDb, P: number, today: string) {
  const [done] = await db.select({ id: s.auditEvents.id }).from(s.auditEvents).where(and(eq(s.auditEvents.practiceId, P), eq(s.auditEvents.action, "seed-reappoint"))).limit(1);
  if (done) return;
  const [cleaning] = await db.select().from(s.recallTypes).where(and(eq(s.recallTypes.practiceId, P), eq(s.recallTypes.name, "Cleaning & exam")));
  const hygs = (await db.select().from(s.providers).where(and(eq(s.providers.practiceId, P), eq(s.providers.kind, "hygienist")))).filter((p) => p.defaultOperatoryId != null);
  if (!cleaning || !hygs.length) return;
  const sixMonths = (iso: string, sign = 1) => {
    const d = new Date(iso + "T12:00:00Z");
    d.setUTCMonth(d.getUTCMonth() + 6 * sign);
    return d.toISOString().slice(0, 10);
  };
  // the demo schedule was all "booked" the moment it was seeded: give its visits believable booking dates
  // (most cleanings booked at the visit six months before, everything else a few weeks ahead)
  const allHyg = new Set((await db.select({ id: s.providers.id }).from(s.providers).where(and(eq(s.providers.practiceId, P), eq(s.providers.kind, "hygienist")))).map((p) => p.id));
  const seeded = await db
    .select({ id: s.appointments.id, date: s.appointments.date, providerId: s.appointments.providerId, recallTypeId: s.appointments.recallTypeId, createdAt: s.appointments.createdAt })
    .from(s.appointments)
    .where(and(eq(s.appointments.practiceId, P), eq(s.appointments.source, "staff")))
    .orderBy(asc(s.appointments.id));
  const pick = rng(777);
  for (const a of seeded) {
    const r = pick();
    const day = (a.recallTypeId != null || allHyg.has(a.providerId)) && r < 0.8 ? sixMonths(a.date, -1) : addDays(a.date, -(5 + Math.floor(r * 25)));
    if (day < a.createdAt.toISOString().slice(0, 10)) await db.update(s.appointments).set({ createdAt: new Date(`${day}T15:00:00Z`) }).where(eq(s.appointments.id, a.id));
  }
  const visits = (await hygieneVisits(db, P, addDays(today, -170), addDays(today, -1), today)).filter((v) => v.date < today);
  const latest = new Map<number, (typeof visits)[number]>();
  for (const v of visits) if (!latest.get(v.patientId) || v.date > latest.get(v.patientId)!.date) latest.set(v.patientId, v);
  const events = await hygieneEvents(db, P, [...latest.keys()], addDays(today, -171));
  const busy = await db
    .select({ date: s.appointments.date, startMin: s.appointments.startMin, durationMin: s.appointments.durationMin, operatoryId: s.appointments.operatoryId, providerId: s.appointments.providerId })
    .from(s.appointments)
    .where(and(eq(s.appointments.practiceId, P), gte(s.appointments.date, today)));
  const off = await db.select().from(s.providerTimeOff).where(eq(s.providerTimeOff.practiceId, P));
  const free = (provId: number, opId: number, date: string, start: number) =>
    !busy.some((b) => b.date === date && (b.operatoryId === opId || b.providerId === provId) && b.startMin < start + 60 && start < b.startMin + b.durationMin) &&
    !off.some((o) => o.providerId === provId && o.startDate <= date && date <= o.endDate);
  const rand = rng(4242);
  for (const v of [...latest.values()].sort((a, b) => a.patientId - b.patientId)) {
    if ((events.get(v.patientId) ?? []).some((e) => e.date > v.date && e.status !== "cancelled" && e.status !== "broken")) continue;
    const r = rand();
    if (r >= 0.85) continue; // never booked
    const created = r < 0.7 ? v.date : r < 0.81 ? [addDays(v.date, 2 + Math.floor(rand() * 18)), today].sort()[0] : v.date;
    const status = r >= 0.81 ? ("cancelled" as const) : rand() < 0.4 ? ("confirmed" as const) : ("scheduled" as const);
    const hyg = hygs.find((h) => h.id === v.providerId) ?? hygs[v.patientId % hygs.length];
    let placed = false;
    for (let shift = 0; shift < 15 && !placed; shift++) {
      const date = addDays(sixMonths(v.date), shift);
      if ([0, 6].includes(new Date(date + "T12:00:00Z").getUTCDay()) || date <= addDays(today, 7)) continue;
      for (const start of [480, 540, 600, 660, 780, 840, 900, 960]) {
        if (!free(hyg.id, hyg.defaultOperatoryId!, date, start)) continue;
        await db.insert(s.appointments).values({
          practiceId: P,
          patientId: v.patientId,
          operatoryId: hyg.defaultOperatoryId!,
          providerId: hyg.id,
          date,
          startMin: start,
          durationMin: 60,
          status,
          reason: cleaning.reason ?? "Recall: exam, prophy",
          recallTypeId: cleaning.id,
          createdAt: new Date(`${created}T${String(14 + (start % 5)).padStart(2, "0")}:30:00Z`),
        });
        if (status !== "cancelled") busy.push({ date, startMin: start, durationMin: 60, operatoryId: hyg.defaultOperatoryId!, providerId: hyg.id });
        placed = true;
        break;
      }
    }
  }
  await db.insert(s.auditEvents).values({ practiceId: P, actor: "system", action: "seed-reappoint", entity: "practice", entityId: P });
}

async function seedProductionGoals(db: AnyDb, P: number) {
  const goals: Record<string, number> = { DDS1: 500000, DDS2: 450000, HYG1: 140000, HYG2: 140000 };
  const provs = await db.select().from(s.providers).where(eq(s.providers.practiceId, P));
  for (const p of provs) if (p.dailyGoalCents == null && goals[p.abbr]) await db.update(s.providers).set({ dailyGoalCents: goals[p.abbr] }).where(eq(s.providers.id, p.id));
  const values: Record<string, number> = { "Cleaning & exam": 17500, "Perio maintenance": 21500 }; // prophy or perio maintenance + periodic exam
  const types = await db.select().from(s.recallTypes).where(eq(s.recallTypes.practiceId, P));
  for (const t of types) if (t.visitFeeCents == null && values[t.name]) await db.update(s.recallTypes).set({ visitFeeCents: values[t.name] }).where(eq(s.recallTypes.id, t.id));
}

// ---------------------------------------------------------------- documents demo data

/** A consent form, an insurance card, a medical clearance, a specialist report and a claim narrative. */
async function seedDocuments(db: AnyDb, P: number, today: string) {
  const [already] = await db.select({ id: s.documents.id }).from(s.documents).where(eq(s.documents.practiceId, P)).limit(1);
  if (already) return;
  const [practice] = await db.select().from(s.practices).where(eq(s.practices.id, P));
  const pts = await db.select().from(s.patients).where(and(eq(s.patients.practiceId, P), eq(s.patients.status, "active"))).orderBy(asc(s.patients.id));
  const name = (p: (typeof pts)[number]) => `${p.firstName} ${p.lastName}`;
  const put = async (p: (typeof pts)[number] | undefined, bytes: Uint8Array, filename: string, category: Parameters<typeof storeDocument>[1]["category"], daysAgo: number, extra: { title?: string; claimId?: number; referralId?: number; note?: string } = {}) => {
    if (!p) return;
    await storeDocument(db, { practiceId: P, patientId: p.id, bytes, filename, category, documentDate: addDays(today, -daysAgo), createdBy: null, today, ...extra });
  };

  // 1) the first insured patient: insurance card and a signed consent
  const [cov] = await db
    .select({ patientId: s.patientInsurance.patientId, memberId: s.patientInsurance.subscriberMemberId, group: s.insurancePlans.groupNumber, carrier: s.carriers.name })
    .from(s.patientInsurance)
    .innerJoin(s.insurancePlans, eq(s.insurancePlans.id, s.patientInsurance.planId))
    .innerJoin(s.carriers, eq(s.carriers.id, s.insurancePlans.carrierId))
    .where(eq(s.patientInsurance.practiceId, P))
    .orderBy(asc(s.patientInsurance.patientId))
    .limit(1);
  const insured = pts.find((p) => p.id === cov?.patientId) ?? pts[0];
  if (cov && insured) {
    await put(insured, await demoInsuranceCard({ carrier: cov.carrier, member: name(insured).toUpperCase(), memberId: cov.memberId ?? "W123456789", group: cov.group ?? "00450" }), "IMG_4471.jpg", "insurance_card", 60, { title: `${cov.carrier} card (front)` });
  }
  await put(insured, demoPdf("Informed Consent: Extraction", [
    `Patient: ${insured ? name(insured) : ""}`,
    "Procedure: Extraction of tooth #1",
    "",
    "I understand the risks of this procedure, including pain, swelling, bleeding,",
    "infection, dry socket, and numbness of the lip, chin or tongue that is usually",
    "temporary. Alternatives, including no treatment, were explained to me.",
    "",
    "Signed: ______________________     Witness: ______________________",
    `${practice?.name ?? ""}`,
  ]), "Signed consent - extraction.pdf", "consent", 45);

  // 2) a medical clearance for the patient whose alerts say to premedicate
  const premed = pts.find((p) => /premedicate|blood thinner|warfarin/i.test(p.medicalAlerts ?? ""));
  await put(premed, demoPdf("Medical Clearance for Dental Treatment", [
    `Patient: ${premed ? name(premed) : ""}`,
    `Alert on file: ${premed?.medicalAlerts ?? ""}`,
    "",
    "The patient may proceed with routine dental treatment, including extractions.",
    "Please follow current premedication guidance where indicated.",
    "",
    "Tom Hayes, MD - Hayes Family Medicine - (919) 555-0290",
  ]), "Hayes clearance letter.pdf", "medical", 30);

  // 3) the specialist's report on a completed referral
  const [ref] = await db.select().from(s.referrals).where(and(eq(s.referrals.practiceId, P), eq(s.referrals.status, "completed"))).limit(1);
  if (ref) {
    const p = pts.find((x) => x.id === ref.patientId);
    await put(p, demoPdf("Oral Surgery Consultation & Treatment Report", [
      `Patient: ${p ? name(p) : ""}`,
      `Referred for: ${ref.reason}`,
      "",
      `Findings and treatment: ${ref.report ?? ""}`,
      "",
      "Thank you for this referral.",
      "Marcus Bell, DDS, MD - Oak Ridge Oral Surgery",
    ]), "Bell report.pdf", "referral_report", 33, { referralId: ref.id, title: "Oral surgery report" });
  }

  // 4) a narrative attached to a claim
  const [claim] = await db.select().from(s.claims).where(and(eq(s.claims.practiceId, P), eq(s.claims.kind, "claim"))).orderBy(asc(s.claims.id)).limit(1);
  if (claim) {
    const p = pts.find((x) => x.id === claim.patientId);
    await put(p, demoPdf("Claim Narrative", [
      `Patient: ${p ? name(p) : ""}     Claim #${claim.id}`,
      "",
      "Recurrent decay under the existing restoration with fracture of the",
      "distolingual cusp. Tooth is not restorable with a direct filling;",
      "full coverage is needed. Radiograph and intraoral photo attached.",
    ]), "Narrative.pdf", "claim_attachment", 10, { claimId: claim.id, title: "Narrative" });
  }
}

// ---------------------------------------------------------------- patient forms demo data

/** Two medical histories a year apart for the perio demo patient; the newer one (unreviewed) adds a blood thinner. */
async function seedForms(db: AnyDb, P: number, today: string) {
  await ensureFormDefaults(db, P);
  const [any] = await db.select({ id: s.formSubmissions.id }).from(s.formSubmissions).where(eq(s.formSubmissions.practiceId, P)).limit(1);
  if (any) return;
  const [tpl] = await db.select().from(s.formTemplates).where(and(eq(s.formTemplates.practiceId, P), eq(s.formTemplates.key, "medical")));
  const pats = await db.select().from(s.patients).where(eq(s.patients.practiceId, P)).orderBy(asc(s.patients.id)).limit(12);
  const adults = pats.filter((p) => p.birthDate && p.birthDate < addDays(today, -365 * 25));
  const p = adults[1];
  if (!tpl || !p) return;
  const no = Object.fromEntries(tpl.fields.filter((f) => f.type === "yesno").map((f) => [f.id, "no"]));
  const versions: [string, Record<string, string | string[]>][] = [
    [addDays(today, -380), { ...no, bp: "yes", meds: "Lisinopril 10 mg", physician: "Dr. Amy Chen, (555) 010-4400" }],
    [addDays(today, -3), { ...no, bp: "yes", bleeding: "yes", bleeding__details: "started warfarin in September", meds: "Lisinopril 10 mg, warfarin 5 mg", physician: "Dr. Amy Chen, (555) 010-4400" }],
  ];
  for (const [date, answers] of versions) {
    const at = new Date(`${date}T14:00:00Z`);
    const signedName = `${p.firstName} ${p.lastName}`;
    const signature = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    await db.insert(s.formSubmissions).values({
      practiceId: P,
      patientId: p.id,
      templateId: tpl.id,
      templateKey: tpl.key,
      templateName: tpl.name,
      templateVersion: tpl.version,
      fields: tpl.fields,
      answers,
      signature,
      signedName,
      signedAt: at,
      contentHash: createHash("sha256").update(canonical({ template: { key: tpl.key, version: tpl.version, fields: tpl.fields }, answers, signature, signedName, signedAt: at.toISOString() })).digest("hex"),
      createdAt: at,
      reviewedAt: date < addDays(today, -30) ? at : null,
    });
  }
}
