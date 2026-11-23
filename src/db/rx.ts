import { and, asc, count, desc, eq, gte, isNull, lte, sql } from "drizzle-orm";
import * as s from "./schema";
import type { AnyDb } from "./recall-setup";
import { checkRx, DEFAULT_RX, type RxIssue, type Schedule } from "../lib/rx";
import { ageFrom, addDays } from "../lib/dates";

/*
 * Prescriptions: the practice's Rx list, writing one (with the safety checks),
 * voiding, printing, and the prescription log.
 */

/** A new practice starts with the common dental prescriptions. Only when its list is empty. */
export async function ensureRxDefaults(db: AnyDb, practiceId: number) {
  const [{ n }] = await db.select({ n: count() }).from(s.rxTemplates).where(eq(s.rxTemplates.practiceId, practiceId));
  if (n > 0) return;
  await db.insert(s.rxTemplates).values(DEFAULT_RX.map((r, i) => ({ practiceId, ...r, schedule: r.schedule ?? null, refills: r.refills ?? 0, note: r.note ?? null, sort: i })));
}

export async function listRxTemplates(db: AnyDb, practiceId: number) {
  await ensureRxDefaults(db, practiceId);
  return db.select().from(s.rxTemplates).where(eq(s.rxTemplates.practiceId, practiceId)).orderBy(desc(s.rxTemplates.active), asc(s.rxTemplates.sort), asc(s.rxTemplates.drug));
}
export type RxTemplate = Awaited<ReturnType<typeof listRxTemplates>>[number];

const rxCols = {
  id: s.prescriptions.id,
  patientId: s.prescriptions.patientId,
  providerId: s.prescriptions.providerId,
  providerName: sql<string>`${s.providers.firstName} || ' ' || ${s.providers.lastName}`,
  drug: s.prescriptions.drug,
  strength: s.prescriptions.strength,
  form: s.prescriptions.form,
  quantity: s.prescriptions.quantity,
  sig: s.prescriptions.sig,
  refills: s.prescriptions.refills,
  schedule: s.prescriptions.schedule,
  dispenseAsWritten: s.prescriptions.dispenseAsWritten,
  note: s.prescriptions.note,
  writtenOn: s.prescriptions.writtenOn,
  warnings: s.prescriptions.warnings,
  printCount: s.prescriptions.printCount,
  voidedAt: s.prescriptions.voidedAt,
  voidReason: s.prescriptions.voidReason,
};

/** A patient's prescriptions, newest first. */
export function patientRx(db: AnyDb, practiceId: number, patientId: number) {
  return db
    .select(rxCols)
    .from(s.prescriptions)
    .innerJoin(s.providers, eq(s.providers.id, s.prescriptions.providerId))
    .where(and(eq(s.prescriptions.practiceId, practiceId), eq(s.prescriptions.patientId, patientId)))
    .orderBy(desc(s.prescriptions.writtenOn), desc(s.prescriptions.id));
}
export type RxRow = Awaited<ReturnType<typeof patientRx>>[number];

export type RxInput = {
  patientId: number;
  providerId: number;
  templateId: number | null;
  drug: string;
  strength: string | null;
  form: string | null;
  quantity: number;
  sig: string;
  refills: number;
  schedule: Schedule | null;
  dispenseAsWritten: boolean;
  note: string | null;
};

/** Run the checks for a draft prescription: the patient, prescriber and recent prescriptions come from the database. */
export async function reviewRx(db: AnyDb, practiceId: number, input: RxInput, today: string): Promise<RxIssue[]> {
  const [p] = await db
    .select({ allergies: s.patients.allergies, medicalAlerts: s.patients.medicalAlerts, birthDate: s.patients.birthDate })
    .from(s.patients)
    .where(and(eq(s.patients.practiceId, practiceId), eq(s.patients.id, input.patientId)));
  if (!p) throw new Error("Patient not found");
  const [prov] = await db.select().from(s.providers).where(and(eq(s.providers.practiceId, practiceId), eq(s.providers.id, input.providerId)));
  if (!prov) throw new Error("Prescriber not found");
  const recent = await db
    .select({ drug: s.prescriptions.drug, writtenOn: s.prescriptions.writtenOn, voidedAt: s.prescriptions.voidedAt })
    .from(s.prescriptions)
    .where(and(eq(s.prescriptions.patientId, input.patientId), gte(s.prescriptions.writtenOn, addDays(today, -30))));
  return checkRx(
    input,
    { allergies: p.allergies, medicalAlerts: p.medicalAlerts, age: ageFrom(p.birthDate, today) },
    { kind: prov.kind, name: `${prov.kind === "dentist" ? "Dr. " : ""}${prov.firstName} ${prov.lastName}`, lastName: prov.lastName, dea: prov.dea },
    recent.map((r) => ({ drug: r.drug, writtenOn: r.writtenOn, voided: r.voidedAt != null })),
    today,
  );
}

/**
 * Write a prescription. Anything that blocks it throws; warnings must be
 * accepted (`accepted` lists exactly the texts shown) and are kept with it.
 */
export async function writeRx(db: AnyDb, practiceId: number, userId: number | null, input: RxInput, accepted: string[], today: string): Promise<{ id: number } | { review: RxIssue[] }> {
  const issues = await reviewRx(db, practiceId, input, today);
  const block = issues.find((i) => i.level === "block");
  if (block) throw new Error(block.text);
  const warns = issues.filter((i) => i.level === "warn").map((i) => i.text);
  if (warns.some((w) => !accepted.includes(w))) return { review: issues };
  if (input.templateId) {
    const [t] = await db.select({ id: s.rxTemplates.id }).from(s.rxTemplates).where(and(eq(s.rxTemplates.practiceId, practiceId), eq(s.rxTemplates.id, input.templateId)));
    if (!t) throw new Error("That Rx list entry wasn't found");
  }
  const [row] = await db
    .insert(s.prescriptions)
    .values({ practiceId, ...input, drug: input.drug.trim(), sig: input.sig.trim(), writtenOn: today, warnings: warns, createdBy: userId })
    .returning({ id: s.prescriptions.id });
  return { id: row.id };
}

export async function voidRx(db: AnyDb, practiceId: number, userId: number | null, id: number, reason: string) {
  const [row] = await db
    .update(s.prescriptions)
    .set({ voidedAt: new Date(), voidedBy: userId, voidReason: reason.trim() })
    .where(and(eq(s.prescriptions.practiceId, practiceId), eq(s.prescriptions.id, id), isNull(s.prescriptions.voidedAt)))
    .returning({ id: s.prescriptions.id });
  if (!row) throw new Error("Prescription not found, or already voided");
}

/** One prescription with everything the printed pad needs. */
export async function rxForPrint(db: AnyDb, practiceId: number, id: number) {
  const [r] = await db
    .select({ rx: s.prescriptions, patient: s.patients, provider: s.providers })
    .from(s.prescriptions)
    .innerJoin(s.patients, eq(s.patients.id, s.prescriptions.patientId))
    .innerJoin(s.providers, eq(s.providers.id, s.prescriptions.providerId))
    .where(and(eq(s.prescriptions.practiceId, practiceId), eq(s.prescriptions.id, id)));
  return r ?? null;
}

export async function markPrinted(db: AnyDb, id: number) {
  await db.update(s.prescriptions).set({ printCount: sql`${s.prescriptions.printCount} + 1`, lastPrintedAt: new Date() }).where(eq(s.prescriptions.id, id));
}

/** Every prescription written in a date range (the log a board or DEA audit asks for). */
export function rxLog(db: AnyDb, practiceId: number, from: string, to: string, f: { controlled?: boolean; providerId?: number | null } = {}) {
  const where = [eq(s.prescriptions.practiceId, practiceId), gte(s.prescriptions.writtenOn, from), lte(s.prescriptions.writtenOn, to)];
  if (f.controlled) where.push(sql`${s.prescriptions.schedule} is not null`);
  if (f.providerId) where.push(eq(s.prescriptions.providerId, f.providerId));
  return db
    .select({ ...rxCols, patientName: sql<string>`${s.patients.lastName} || ', ' || ${s.patients.firstName}`, chartNo: s.patients.chartNo, birthDate: s.patients.birthDate })
    .from(s.prescriptions)
    .innerJoin(s.providers, eq(s.providers.id, s.prescriptions.providerId))
    .innerJoin(s.patients, eq(s.patients.id, s.prescriptions.patientId))
    .where(and(...where))
    .orderBy(desc(s.prescriptions.writtenOn), desc(s.prescriptions.id));
}
