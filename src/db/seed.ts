import { and, asc, count, eq, inArray, isNull, lt } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import * as s from "./schema";
import { addDays, todayISO } from "../lib/dates";
import { hashPassword } from "../lib/password";
import { npiFrom9 } from "../lib/claim-check";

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

    // --- history: completed work + payments in the last ~90 days, and some treatment plans
    for (const p of allPatients) {
      const visits = 1 + Math.floor(rand() * 2);
      for (let v = 0; v < visits; v++) {
        const day = addDays(today, -Math.floor(10 + rand() * 80));
        const prov = rand() < 0.5 ? hyg1 : hyg2;
        const work = ["D0120", "D0274", "D1110"];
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
      const book = async (op: typeof ops[number], provId: number, start: number, dur: number, reason: string) => {
        let p = pick(allPatients);
        for (let tries = 0; used.has(p.id) && tries < 10; tries++) p = pick(allPatients);
        used.add(p.id);
        const status: (typeof s.appointmentStatus.enumValues)[number] =
          d < 0 ? (rand() < 0.9 ? "complete" : "broken") : d === 0 ? pick(["confirmed", "arrived", "scheduled", "seated"] as const) : rand() < 0.5 ? "confirmed" : "scheduled";
        await tx.insert(s.appointments).values({ practiceId: P, patientId: p.id, operatoryId: op.id, providerId: provId, date, startMin: start, durationMin: dur, status, reason });
      };
      for (const [i, op] of hygOps.entries()) {
        for (let t = 8 * 60; t < 17 * 60; t += 60) {
          if (t === 12 * 60) continue; // lunch
          if (rand() < 0.8) await book(op, i === 0 ? hyg1.id : hyg2.id, t, 60, "Recall: exam, prophy, BWX");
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
