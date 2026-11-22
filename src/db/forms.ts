import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import * as s from "./schema";
import type { AnyDb } from "./recall-setup";
import { deliver } from "../jobs/reminders";
import { canonical, chartChanges, DEFAULT_FORMS, validateAnswers, type FormAnswers, type MappableField, type PatientSnapshot } from "../lib/forms";
import { localClock } from "../lib/dates";
import { toE164 } from "../lib/recall";

/*
 * Patient forms engine. Used from the public form page (no sign-in: the link
 * plus the patient's birth date), from staff screens, and from online booking.
 */

export const sha = (t: string) => createHash("sha256").update(t).digest("hex");
export class FormError extends Error {}
const MAX_DOB_ATTEMPTS = 5;

export async function ensureFormDefaults(db: AnyDb, practiceId: number) {
  const [any] = await db.select({ id: s.formTemplates.id }).from(s.formTemplates).where(eq(s.formTemplates.practiceId, practiceId)).limit(1);
  if (any) return;
  await db.insert(s.formTemplates).values(DEFAULT_FORMS.map((f, i) => ({ ...f, practiceId, sort: i + 1 })));
}

export async function activeTemplates(db: AnyDb, practiceId: number) {
  await ensureFormDefaults(db, practiceId);
  return db.select().from(s.formTemplates).where(and(eq(s.formTemplates.practiceId, practiceId), eq(s.formTemplates.active, true))).orderBy(asc(s.formTemplates.sort), asc(s.formTemplates.id));
}

/** Create a packet of forms for a patient; returns the one-time link token. */
export async function createPacket(db: AnyDb, practiceId: number, opts: { patientId: number; templateIds?: number[]; via: "sms" | "email" | "link" | "office" | "booking"; appointmentId?: number | null; createdBy: number | null; days?: number }) {
  const templates = await activeTemplates(db, practiceId);
  const ids = opts.templateIds?.length ? templates.filter((t) => opts.templateIds!.includes(t.id)).map((t) => t.id) : templates.filter((t) => t.newPatient).map((t) => t.id);
  if (!ids.length) throw new FormError("Pick at least one form");
  const token = randomBytes(18).toString("base64url");
  const [p] = await db
    .insert(s.formPackets)
    .values({ practiceId, patientId: opts.patientId, templateIds: ids, tokenHash: sha(token), sentVia: opts.via, appointmentId: opts.appointmentId ?? null, expiresAt: new Date(Date.now() + (opts.days ?? 14) * 86_400_000), createdBy: opts.createdBy })
    .returning({ id: s.formPackets.id });
  return { packetId: p.id, token, path: `/forms/${token}` };
}

/** Text or email the link (texts only with consent). */
export async function sendPacketLink(db: AnyDb, practice: typeof s.practices.$inferSelect, patient: typeof s.patients.$inferSelect, url: string, channel: "sms" | "email") {
  const name = patient.preferredName ?? patient.firstName;
  const body = `Hi ${name}, ${practice.name} here. Please fill in your forms before your visit: ${url} (you'll be asked for your date of birth).`;
  if (channel === "sms") {
    const to = patient.textOk ? toE164(patient.phone) : null;
    if (!to) throw new FormError(patient.textOk ? "No mobile number on file" : "This patient hasn't agreed to texts");
    return deliver(db, { practiceId: practice.id, patientId: patient.id, purpose: "manual" }, { channel: "sms", to, body });
  }
  if (!patient.email || !patient.emailOk) throw new FormError(patient.email ? "This patient opted out of email" : "No email on file");
  return deliver(db, { practiceId: practice.id, patientId: patient.id, purpose: "manual" }, { channel: "email", to: patient.email, subject: `Your forms for ${practice.name}`, body });
}

export async function packetByToken(db: AnyDb, token: string) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  const [row] = await db
    .select({ packet: s.formPackets, patient: s.patients, practice: s.practices })
    .from(s.formPackets)
    .innerJoin(s.patients, eq(s.patients.id, s.formPackets.patientId))
    .innerJoin(s.practices, eq(s.practices.id, s.formPackets.practiceId))
    .where(eq(s.formPackets.tokenHash, sha(token)));
  if (!row) return null;
  const templates = await db.select().from(s.formTemplates).where(inArray(s.formTemplates.id, row.packet.templateIds));
  const ordered = row.packet.templateIds.map((id) => templates.find((t) => t.id === id)).filter((t): t is (typeof templates)[number] => !!t);
  const done = await db.select({ templateId: s.formSubmissions.templateId }).from(s.formSubmissions).where(eq(s.formSubmissions.packetId, row.packet.id));
  const expired = row.packet.expiresAt.getTime() < Date.now();
  const locked = row.packet.dobAttempts >= MAX_DOB_ATTEMPTS;
  return { ...row, templates: ordered, submitted: new Set(done.map((d) => d.templateId)), expired, locked };
}

/** The birth-date check. Returns a session secret for a cookie; five wrong tries lock the link. */
export async function verifyBirthDate(db: AnyDb, token: string, dob: string) {
  const found = await packetByToken(db, token);
  if (!found) throw new FormError("This link isn't valid.");
  const { packet, patient } = found;
  if (packet.status !== "open" || found.expired) throw new FormError("This link has expired. Please ask the office for a new one.");
  if (found.locked) throw new FormError("Too many tries. Please call the office.");
  if (!patient.birthDate || patient.birthDate !== dob) {
    await db.update(s.formPackets).set({ dobAttempts: packet.dobAttempts + 1 }).where(eq(s.formPackets.id, packet.id));
    const left = MAX_DOB_ATTEMPTS - packet.dobAttempts - 1;
    throw new FormError(left > 0 ? `That date of birth doesn't match our records. ${left} ${left === 1 ? "try" : "tries"} left.` : "Too many tries. Please call the office.");
  }
  const secret = randomBytes(24).toString("base64url");
  await db.update(s.formPackets).set({ sessionHash: sha(secret), dobAttempts: 0, openedAt: packet.openedAt ?? new Date() }).where(eq(s.formPackets.id, packet.id));
  return { packetId: packet.id, secret };
}

export function sessionMatches(packet: { sessionHash: string | null }, secret: string | undefined) {
  if (!packet.sessionHash || !secret) return false;
  const a = Buffer.from(packet.sessionHash);
  const b = Buffer.from(sha(secret));
  return a.length === b.length && timingSafeEqual(a, b);
}

export function patientSnapshot(p: typeof s.patients.$inferSelect): PatientSnapshot {
  return { firstName: p.firstName, lastName: p.lastName, preferredName: p.preferredName, birthDate: p.birthDate, sex: p.sex, phone: p.phone, email: p.email, address1: p.address1, city: p.city, state: p.state, zip: p.zip, textOk: p.textOk, allergies: p.allergies, medicalAlerts: p.medicalAlerts };
}

/** The patient's most recent answers to each form, for prefilling and "what changed". */
export async function lastAnswers(db: AnyDb, patientId: number) {
  const rows = await db.select().from(s.formSubmissions).where(eq(s.formSubmissions.patientId, patientId)).orderBy(desc(s.formSubmissions.createdAt), desc(s.formSubmissions.id));
  const m = new Map<string, FormAnswers>();
  for (const r of rows) if (!m.has(r.templateKey)) m.set(r.templateKey, r.answers);
  return m;
}

/** Save one completed form from the public page. */
export async function submitForm(db: AnyDb, token: string, secret: string | undefined, input: { templateId: number; answers: FormAnswers; signature: string | null; signedName: string | null }, meta: { ip?: string | null; userAgent?: string | null }) {
  const found = await packetByToken(db, token);
  if (!found) throw new FormError("This link isn't valid.");
  const { packet, patient, practice } = found;
  if (packet.status !== "open" || found.expired) throw new FormError("This link has expired. Please ask the office for a new one.");
  if (!sessionMatches(packet, secret)) throw new FormError("Please confirm your date of birth again.");
  const tpl = found.templates.find((t) => t.id === input.templateId);
  if (!tpl) throw new FormError("That form isn't part of this request");
  if (found.submitted.has(tpl.id)) throw new FormError("You've already sent this form");
  const today = localClock(new Date(), practice.timezone).date;
  const { answers, errors } = validateAnswers(tpl.fields, input.answers ?? {}, today);
  const firstError = Object.entries(errors)[0];
  if (firstError) {
    const label = tpl.fields.find((f) => f.id === firstError[0])?.label ?? "A question";
    throw new FormError(`${label}: ${firstError[1]}`);
  }
  let signature: string | null = null;
  let signedName: string | null = null;
  if (tpl.requiresSignature) {
    signedName = (input.signedName ?? "").trim().slice(0, 120);
    if (!signedName) throw new FormError("Type your full name to sign");
    if (!input.signature || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(input.signature) || input.signature.length > 400_000) throw new FormError("Please sign in the box");
    signature = input.signature;
  }
  const signedAt = tpl.requiresSignature ? new Date() : null;
  const contentHash = sha(canonical({ template: { key: tpl.key, version: tpl.version, fields: tpl.fields }, answers, signature, signedName, signedAt: signedAt?.toISOString() ?? null }));
  return db.transaction(async (tx) => {
    const [sub] = await tx
      .insert(s.formSubmissions)
      .values({ practiceId: practice.id, patientId: patient.id, packetId: packet.id, templateId: tpl.id, templateKey: tpl.key, templateName: tpl.name, templateVersion: tpl.version, fields: tpl.fields, answers, signature, signedName, signedAt, contentHash, ip: meta.ip ?? null, userAgent: meta.userAgent?.slice(0, 300) ?? null })
      .returning({ id: s.formSubmissions.id });
    const doneNow = found.submitted.size + 1 >= found.templates.length;
    if (doneNow) await tx.update(s.formPackets).set({ status: "completed", completedAt: new Date() }).where(eq(s.formPackets.id, packet.id));
    await tx.insert(s.auditEvents).values({ practiceId: practice.id, userId: null, actor: "Patient (forms link)", action: "submit", entity: "form_submission", entityId: sub.id, data: { patientId: patient.id, form: tpl.name, packetId: packet.id } });
    return { submissionId: sub.id, packetComplete: doneNow };
  });
}

const APPLY_COLUMNS: Record<MappableField | "medicalAlerts", keyof typeof s.patients.$inferInsert> = {
  firstName: "firstName",
  lastName: "lastName",
  preferredName: "preferredName",
  birthDate: "birthDate",
  sex: "sex",
  phone: "phone",
  email: "email",
  address1: "address1",
  city: "city",
  state: "state",
  zip: "zip",
  textOk: "textOk",
  allergies: "allergies",
  medicalAlerts: "medicalAlerts",
};

/** Staff copy the chosen changes from a form into the chart, and mark it reviewed. */
export async function applySubmission(db: AnyDb, practiceId: number, submissionId: number, fields: string[], user: { id: number; name: string }) {
  const [row] = await db
    .select({ sub: s.formSubmissions, patient: s.patients })
    .from(s.formSubmissions)
    .innerJoin(s.patients, eq(s.patients.id, s.formSubmissions.patientId))
    .where(and(eq(s.formSubmissions.practiceId, practiceId), eq(s.formSubmissions.id, submissionId)));
  if (!row) throw new FormError("Form not found");
  const changes = chartChanges(row.sub.fields, row.sub.answers, patientSnapshot(row.patient)).filter((c) => fields.includes(c.field));
  const set: Record<string, unknown> = {};
  for (const c of changes) set[APPLY_COLUMNS[c.field]] = typeof c.value === "string" ? c.value || null : c.value;
  await db.transaction(async (tx) => {
    if (Object.keys(set).length) await tx.update(s.patients).set(set).where(eq(s.patients.id, row.patient.id));
    await tx.update(s.formSubmissions).set({ reviewedAt: new Date(), reviewedBy: user.id, ...(changes.length ? { appliedAt: new Date(), appliedBy: user.id } : {}) }).where(eq(s.formSubmissions.id, submissionId));
    await tx.insert(s.auditEvents).values({ practiceId, userId: user.id, actor: user.name, action: changes.length ? "apply_form" : "review_form", entity: "patient", entityId: row.patient.id, data: { submissionId, changes: changes.map((c) => ({ field: c.field, from: c.from, to: c.to })) } });
  });
  return { applied: changes.length };
}
