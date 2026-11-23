import { and, asc, desc, eq, inArray, lte, notInArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import * as s from "./schema";
import type { AnyDb } from "./recall-setup";
import { referralAlert, referralNeedsAttention, sourceBucket, type ReferralAlert, type ReferralStatus, type Urgency } from "../lib/referrals";
import { formatDate } from "../lib/dates";

/*
 * Referrals: the specialist directory, patients sent out (followed until the
 * report is back), who referred each new patient, and the sources report.
 */

const short = (d: string) => formatDate(d, { month: "short", day: "numeric", year: undefined });

export function listContacts(db: AnyDb, practiceId: number) {
  return db.select().from(s.referralContacts).where(eq(s.referralContacts.practiceId, practiceId)).orderBy(desc(s.referralContacts.active), asc(s.referralContacts.specialty), asc(s.referralContacts.name));
}
export type ReferralContact = Awaited<ReturnType<typeof listContacts>>[number];

export type ReferralView = "attention" | "open" | "done";

export type ReferralRow = {
  id: number;
  patientId: number;
  patientName: string;
  chartNo: string;
  phone: string | null;
  contactId: number;
  contactName: string;
  contactPractice: string | null;
  specialty: string;
  contactPhone: string | null;
  providerAbbr: string | null;
  reason: string;
  teeth: string | null;
  urgency: Urgency;
  status: ReferralStatus;
  sentOn: string;
  visitOn: string | null;
  completedOn: string | null;
  report: string | null;
  declinedReason: string | null;
  lastFollowUpOn: string | null;
  followUpNote: string | null;
  enclosures: string[];
  alert: ReferralAlert | null;
};

/** Referrals out, newest first; "attention" is the follow-up list. */
export async function referralRows(db: AnyDb, practiceId: number, today: string, f: { view?: ReferralView; contactId?: number | null; patientId?: number | null } = {}): Promise<ReferralRow[]> {
  const where = [eq(s.referrals.practiceId, practiceId)];
  if (f.patientId) where.push(eq(s.referrals.patientId, f.patientId));
  if (f.contactId) where.push(eq(s.referrals.contactId, f.contactId));
  if (!f.patientId) where.push(f.view === "done" ? inArray(s.referrals.status, ["completed", "declined"]) : notInArray(s.referrals.status, ["completed", "declined"]));
  const rows = await db
    .select({
      id: s.referrals.id,
      patientId: s.referrals.patientId,
      patientName: sql<string>`${s.patients.firstName} || ' ' || ${s.patients.lastName}`,
      chartNo: s.patients.chartNo,
      phone: s.patients.phone,
      contactId: s.referrals.contactId,
      contactName: s.referralContacts.name,
      contactPractice: s.referralContacts.practiceName,
      specialty: s.referralContacts.specialty,
      contactPhone: s.referralContacts.phone,
      providerAbbr: s.providers.abbr,
      reason: s.referrals.reason,
      teeth: s.referrals.teeth,
      urgency: s.referrals.urgency,
      status: s.referrals.status,
      sentOn: s.referrals.sentOn,
      visitOn: s.referrals.visitOn,
      completedOn: s.referrals.completedOn,
      report: s.referrals.report,
      declinedReason: s.referrals.declinedReason,
      lastFollowUpOn: s.referrals.lastFollowUpOn,
      followUpNote: s.referrals.followUpNote,
      enclosures: s.referrals.enclosures,
    })
    .from(s.referrals)
    .innerJoin(s.patients, eq(s.patients.id, s.referrals.patientId))
    .innerJoin(s.referralContacts, eq(s.referralContacts.id, s.referrals.contactId))
    .leftJoin(s.providers, eq(s.providers.id, s.referrals.providerId))
    .where(and(...where))
    .orderBy(desc(s.referrals.sentOn), desc(s.referrals.id))
    .limit(f.view === "done" ? 200 : 500);
  const out = rows.map((r) => ({ ...r, alert: referralAlert(r, today, short) }));
  if (f.view === "attention") return out.filter((r) => referralNeedsAttention(r.alert)).sort((a, b) => Number(b.alert?.level === "danger") - Number(a.alert?.level === "danger") || a.sentOn.localeCompare(b.sentOn));
  return out;
}

async function ownPatient(db: AnyDb, practiceId: number, patientId: number) {
  const [p] = await db.select({ id: s.patients.id }).from(s.patients).where(and(eq(s.patients.practiceId, practiceId), eq(s.patients.id, patientId)));
  if (!p) throw new Error("Patient not found");
}
async function ownContact(db: AnyDb, practiceId: number, contactId: number) {
  const [c] = await db.select({ id: s.referralContacts.id }).from(s.referralContacts).where(and(eq(s.referralContacts.practiceId, practiceId), eq(s.referralContacts.id, contactId)));
  if (!c) throw new Error("Specialist not found");
}

export type NewReferral = { patientId: number; contactId: number; providerId: number | null; reason: string; teeth: string | null; urgency: Urgency; enclosures: string[]; sentOn: string };

export async function createReferral(db: AnyDb, practiceId: number, userId: number | null, v: NewReferral, today: string) {
  await ownPatient(db, practiceId, v.patientId);
  await ownContact(db, practiceId, v.contactId);
  if (v.sentOn > today) throw new Error("The sent date can't be in the future");
  const [r] = await db.insert(s.referrals).values({ practiceId, ...v, createdBy: userId }).returning({ id: s.referrals.id });
  return r.id;
}

async function getReferral(db: AnyDb, practiceId: number, id: number) {
  const [r] = await db.select().from(s.referrals).where(and(eq(s.referrals.practiceId, practiceId), eq(s.referrals.id, id)));
  if (!r) throw new Error("Referral not found");
  return r;
}

/** Move a referral along: booked with the specialist, seen (with the report), declined, or reopened. */
export async function updateReferralStatus(
  db: AnyDb,
  practiceId: number,
  id: number,
  v: { status: "scheduled"; visitOn: string | null } | { status: "completed"; completedOn: string; report: string | null } | { status: "declined"; reason: string } | { status: "sent" },
  today: string,
) {
  const r = await getReferral(db, practiceId, id);
  if (v.status === "scheduled") {
    if (r.status === "completed" || r.status === "declined") throw new Error("This referral is closed; reopen it first");
    await db.update(s.referrals).set({ status: "scheduled", visitOn: v.visitOn }).where(eq(s.referrals.id, id));
  } else if (v.status === "completed") {
    if (v.completedOn > today) throw new Error("The date can't be in the future");
    if (v.completedOn < r.sentOn) throw new Error("It can't be done before it was sent");
    await db.update(s.referrals).set({ status: "completed", completedOn: v.completedOn, report: v.report, visitOn: r.visitOn ?? v.completedOn }).where(eq(s.referrals.id, id));
  } else if (v.status === "declined") {
    await db.update(s.referrals).set({ status: "declined", declinedReason: v.reason }).where(eq(s.referrals.id, id));
  } else {
    await db.update(s.referrals).set({ status: r.visitOn ? "scheduled" : "sent", completedOn: null, declinedReason: null }).where(eq(s.referrals.id, id));
  }
}

/** Called the patient or the specialist: note it, and the follow-up clock restarts. */
export async function logFollowUp(db: AnyDb, practiceId: number, id: number, note: string, today: string) {
  await getReferral(db, practiceId, id);
  await db.update(s.referrals).set({ lastFollowUpOn: today, followUpNote: note }).where(eq(s.referrals.id, id));
}

// ---------------------------------------------------------------- referred by

export type ReferredBy = { source: string | null; patientId: number | null; contactId: number | null; note: string | null };

/** Record how a patient found us. A referring patient must be another patient of this practice. */
export async function setReferredBy(db: AnyDb, practiceId: number, patientId: number, v: ReferredBy) {
  await ownPatient(db, practiceId, patientId);
  if (v.patientId) {
    if (v.patientId === patientId) throw new Error("A patient can't refer themself");
    await ownPatient(db, practiceId, v.patientId);
  }
  if (v.contactId) await ownContact(db, practiceId, v.contactId);
  const source = v.patientId ? "Patient" : v.contactId ? "Doctor" : v.source;
  const [cur] = await db.select({ p: s.patients.referredByPatientId, c: s.patients.referredByContactId }).from(s.patients).where(eq(s.patients.id, patientId));
  const changedReferrer = cur.p !== v.patientId || cur.c !== v.contactId;
  await db
    .update(s.patients)
    .set({ referralSource: source, referredByPatientId: v.patientId, referredByContactId: v.contactId, referralNote: v.note, ...(changedReferrer ? { referralThankedOn: null } : {}) })
    .where(eq(s.patients.id, patientId));
}

/** Who referred this patient, and whom this patient has referred. */
export async function referralInfo(db: AnyDb, practiceId: number, patientId: number) {
  const ref = alias(s.patients, "ref");
  const [p] = await db
    .select({
      source: s.patients.referralSource,
      note: s.patients.referralNote,
      thankedOn: s.patients.referralThankedOn,
      byPatientId: s.patients.referredByPatientId,
      byPatientName: sql<string | null>`${ref.firstName} || ' ' || ${ref.lastName}`,
      byContactId: s.patients.referredByContactId,
      byContactName: s.referralContacts.name,
    })
    .from(s.patients)
    .leftJoin(ref, eq(ref.id, s.patients.referredByPatientId))
    .leftJoin(s.referralContacts, eq(s.referralContacts.id, s.patients.referredByContactId))
    .where(and(eq(s.patients.practiceId, practiceId), eq(s.patients.id, patientId)));
  if (!p) throw new Error("Patient not found");
  const referred = await db
    .select({ id: s.patients.id, name: sql<string>`${s.patients.firstName} || ' ' || ${s.patients.lastName}`, createdAt: s.patients.createdAt, thankedOn: s.patients.referralThankedOn })
    .from(s.patients)
    .where(and(eq(s.patients.practiceId, practiceId), eq(s.patients.referredByPatientId, patientId)))
    .orderBy(desc(s.patients.createdAt));
  return { ...p, referred };
}

export async function markThanked(db: AnyDb, practiceId: number, patientIds: number[], today: string) {
  if (!patientIds.length) return;
  await db.update(s.patients).set({ referralThankedOn: today }).where(and(eq(s.patients.practiceId, practiceId), inArray(s.patients.id, patientIds)));
}

// ---------------------------------------------------------------- sources report

/**
 * New patients added in a date range (practice time), by where they came
 * from, with what they've been charged since; and who referred the most.
 */
export async function sourcesReport(db: AnyDb, practiceId: number, from: string, to: string) {
  const [practice] = await db.select({ tz: s.practices.timezone }).from(s.practices).where(eq(s.practices.id, practiceId));
  const joined = sql<string>`(${s.patients.createdAt} at time zone ${practice?.tz ?? "America/New_York"})::date`;
  const ref = alias(s.patients, "ref");
  const pts = await db
    .select({
      id: s.patients.id,
      name: sql<string>`${s.patients.firstName} || ' ' || ${s.patients.lastName}`,
      joined,
      referralSource: s.patients.referralSource,
      referredByPatientId: s.patients.referredByPatientId,
      referredByContactId: s.patients.referredByContactId,
      thankedOn: s.patients.referralThankedOn,
      byPatientName: sql<string | null>`${ref.firstName} || ' ' || ${ref.lastName}`,
      byContactName: s.referralContacts.name,
    })
    .from(s.patients)
    .leftJoin(ref, eq(ref.id, s.patients.referredByPatientId))
    .leftJoin(s.referralContacts, eq(s.referralContacts.id, s.patients.referredByContactId))
    .where(and(eq(s.patients.practiceId, practiceId), sql`${joined} between ${from} and ${to}`));
  const ids = pts.map((p) => p.id);
  const charges = ids.length
    ? await db
        .select({ patientId: s.ledgerEntries.patientId, cents: sql<number>`coalesce(sum(${s.ledgerEntries.amountCents}), 0)::int` })
        .from(s.ledgerEntries)
        .where(and(inArray(s.ledgerEntries.patientId, ids), eq(s.ledgerEntries.kind, "charge"), lte(s.ledgerEntries.postedOn, to)))
        .groupBy(s.ledgerEntries.patientId)
    : [];
  const chargeOf = new Map(charges.map((c) => [c.patientId, c.cents]));
  const buckets = new Map<string, { patients: number; productionCents: number }>();
  const referrers = new Map<string, { kind: "patient" | "doctor"; id: number; name: string; patients: { id: number; name: string; thankedOn: string | null }[] }>();
  for (const p of pts) {
    const b = sourceBucket(p);
    const cur = buckets.get(b) ?? { patients: 0, productionCents: 0 };
    buckets.set(b, { patients: cur.patients + 1, productionCents: cur.productionCents + (chargeOf.get(p.id) ?? 0) });
    const who = p.referredByPatientId ? { kind: "patient" as const, id: p.referredByPatientId, name: p.byPatientName ?? "?" } : p.referredByContactId ? { kind: "doctor" as const, id: p.referredByContactId, name: p.byContactName ?? "?" } : null;
    if (who) {
      const k = `${who.kind}:${who.id}`;
      const r = referrers.get(k) ?? { ...who, patients: [] };
      r.patients.push({ id: p.id, name: p.name, thankedOn: p.thankedOn });
      referrers.set(k, r);
    }
  }
  return {
    total: pts.length,
    buckets: [...buckets.entries()].map(([source, v]) => ({ source, ...v })).sort((a, b) => b.patients - a.patients || a.source.localeCompare(b.source)),
    referrers: [...referrers.values()].sort((a, b) => b.patients.length - a.patients.length || a.name.localeCompare(b.name)),
  };
}

/** Patients referred by this patient or doctor who haven't been thanked yet. */
export async function unthanked(db: AnyDb, practiceId: number, by: { patientId?: number; contactId?: number }) {
  return db
    .select({ id: s.patients.id, name: sql<string>`${s.patients.firstName} || ' ' || ${s.patients.lastName}` })
    .from(s.patients)
    .where(
      and(
        eq(s.patients.practiceId, practiceId),
        sql`${s.patients.referralThankedOn} is null`,
        by.patientId ? eq(s.patients.referredByPatientId, by.patientId) : by.contactId ? eq(s.patients.referredByContactId, by.contactId) : sql`false`,
      ),
    );
}

/** The referring patient or doctor, as addressed on the thank-you letter. */
export async function referrerFor(db: AnyDb, practiceId: number, kind: "patient" | "doctor", id: number) {
  if (kind === "patient") {
    const [p] = await db.select().from(s.patients).where(and(eq(s.patients.practiceId, practiceId), eq(s.patients.id, id)));
    return p ? { kind, name: `${p.firstName} ${p.lastName}`, firstName: p.preferredName ?? p.firstName, address: [p.address1, [[p.city, p.state].filter(Boolean).join(", "), p.zip].filter(Boolean).join(" ")].filter(Boolean) as string[] } : null;
  }
  const [c] = await db.select().from(s.referralContacts).where(and(eq(s.referralContacts.practiceId, practiceId), eq(s.referralContacts.id, id)));
  return c ? { kind, name: c.name, firstName: c.name, practiceName: c.practiceName, address: c.address ? [c.address] : [] } : null;
}

/** One referral with what the letter needs: patient, specialist, dentist, primary insurance. */
export async function referralForLetter(db: AnyDb, practiceId: number, id: number) {
  const [r] = await db
    .select({ r: s.referrals, patient: s.patients, contact: s.referralContacts, provider: s.providers })
    .from(s.referrals)
    .innerJoin(s.patients, eq(s.patients.id, s.referrals.patientId))
    .innerJoin(s.referralContacts, eq(s.referralContacts.id, s.referrals.contactId))
    .leftJoin(s.providers, eq(s.providers.id, s.referrals.providerId))
    .where(and(eq(s.referrals.practiceId, practiceId), eq(s.referrals.id, id)));
  if (!r) return null;
  const [ins] = await db
    .select({ carrier: s.carriers.name, memberId: s.patientInsurance.subscriberMemberId, group: s.insurancePlans.groupNumber })
    .from(s.patientInsurance)
    .innerJoin(s.insurancePlans, eq(s.insurancePlans.id, s.patientInsurance.planId))
    .innerJoin(s.carriers, eq(s.carriers.id, s.insurancePlans.carrierId))
    .where(and(eq(s.patientInsurance.patientId, r.patient.id), eq(s.patientInsurance.ordinal, 1)));
  return { ...r, insurance: ins ?? null };
}
