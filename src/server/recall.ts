import "server-only";
import { headers } from "next/headers";
import { and, asc, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { schema as s } from "@/db";
import { ensureRecallDefaults, loadRecallRows, type RecallRow } from "@/db/recall-setup";
import { addDays } from "@/lib/dates";
import type { Ctx } from "@/lib/session";

export type { RecallRow };

export async function listRecallTypes(ctx: Ctx, opts: { includeInactive?: boolean } = {}) {
  await ensureRecallDefaults(ctx.db, ctx.practiceId);
  return ctx.db
    .select()
    .from(s.recallTypes)
    .where(and(eq(s.recallTypes.practiceId, ctx.practiceId), opts.includeInactive ? undefined : eq(s.recallTypes.active, true)))
    .orderBy(asc(s.recallTypes.sort), asc(s.recallTypes.id));
}

export async function listReminderRules(ctx: Ctx) {
  await ensureRecallDefaults(ctx.db, ctx.practiceId);
  return ctx.db.select().from(s.reminderRules).where(eq(s.reminderRules.practiceId, ctx.practiceId)).orderBy(asc(s.reminderRules.kind), asc(s.reminderRules.sort), asc(s.reminderRules.id));
}

export type RecallFilters = {
  from: string | null; // due on/after
  to: string; // due on/before
  typeId: number | null;
  providerId: number | null;
  show: "unscheduled" | "scheduled" | "all";
};

export type RecallListRow = RecallRow & { alsoDue: string[] };

/**
 * The recall list: who is due, sorted most overdue first. Ride-along recalls
 * (x-rays, which don't send reminders of their own) fold into the patient's
 * main row as "also due", unless the list is filtered to that type.
 */
export async function recallList(ctx: Ctx, f: RecallFilters): Promise<RecallListRow[]> {
  await ensureRecallDefaults(ctx.db, ctx.practiceId);
  const all = await loadRecallRows(ctx.db, ctx.practiceId, ctx.today);
  const main = new Map<number, RecallRow>();
  for (const r of all) if (r.remind && (!main.has(r.patientId) || r.due < main.get(r.patientId)!.due)) main.set(r.patientId, r);
  const rows: RecallListRow[] = all
    .filter((r) => f.typeId || r.remind || !main.has(r.patientId))
    .map((r) => ({
      ...r,
      alsoDue: f.typeId || !r.remind || main.get(r.patientId)?.id !== r.id ? [] : all.filter((x) => x.patientId === r.patientId && !x.remind && x.due <= addDays(ctx.today, 30)).map((x) => x.typeName),
    }));
  return rows
    .filter((r) => (!f.from || r.due >= f.from) && r.due <= f.to)
    .filter((r) => !f.typeId || r.recallTypeId === f.typeId)
    .filter((r) => !f.providerId || r.primaryProviderId === f.providerId)
    .filter((r) => (f.show === "all" ? true : f.show === "scheduled" ? !!r.bookedId : !r.bookedId))
    .sort((a, b) => a.due.localeCompare(b.due) || a.lastName.localeCompare(b.lastName));
}

export async function patientRecalls(ctx: Ctx, patientId: number) {
  await ensureRecallDefaults(ctx.db, ctx.practiceId);
  const rows = await loadRecallRows(ctx.db, ctx.practiceId, ctx.today, { patientId, includeInactive: true });
  return rows.sort((a, b) => Number(b.active) - Number(a.active) || a.typeSort - b.typeSort);
}

const commCols = {
  id: s.communications.id,
  patientId: s.communications.patientId,
  channel: s.communications.channel,
  direction: s.communications.direction,
  purpose: s.communications.purpose,
  status: s.communications.status,
  outcome: s.communications.outcome,
  appointmentId: s.communications.appointmentId,
  recallTypeId: s.communications.recallTypeId,
  toAddress: s.communications.toAddress,
  subject: s.communications.subject,
  body: s.communications.body,
  transport: s.communications.transport,
  error: s.communications.error,
  respondedAt: s.communications.respondedAt,
  createdAt: s.communications.createdAt,
  byName: s.users.name,
  ruleName: s.reminderRules.name,
  recallName: s.recallTypes.name,
};

export async function patientCommunications(ctx: Ctx, patientId: number) {
  return ctx.db
    .select(commCols)
    .from(s.communications)
    .leftJoin(s.users, eq(s.users.id, s.communications.createdBy))
    .leftJoin(s.reminderRules, eq(s.reminderRules.id, s.communications.ruleId))
    .leftJoin(s.recallTypes, eq(s.recallTypes.id, s.communications.recallTypeId))
    .where(and(eq(s.communications.practiceId, ctx.practiceId), eq(s.communications.patientId, patientId)))
    .orderBy(desc(s.communications.createdAt), desc(s.communications.id))
    .limit(100);
}

/** Everything sent or logged recently, newest first (the outbox / communication log). */
export async function recentCommunications(ctx: Ctx, days: number) {
  return ctx.db
    .select({ ...commCols, patientName: sql<string>`${s.patients.firstName} || ' ' || ${s.patients.lastName}` })
    .from(s.communications)
    .innerJoin(s.patients, eq(s.patients.id, s.communications.patientId))
    .leftJoin(s.users, eq(s.users.id, s.communications.createdBy))
    .leftJoin(s.reminderRules, eq(s.reminderRules.id, s.communications.ruleId))
    .leftJoin(s.recallTypes, eq(s.recallTypes.id, s.communications.recallTypeId))
    .where(and(eq(s.communications.practiceId, ctx.practiceId), gte(s.communications.createdAt, new Date(`${addDays(ctx.today, -days)}T00:00:00Z`))))
    .orderBy(desc(s.communications.createdAt), desc(s.communications.id))
    .limit(300);
}

/** Reminder history per appointment, for the schedule's side panel. */
export async function reminderHistory(ctx: Ctx, appointmentIds: number[]) {
  if (!appointmentIds.length) return new Map<number, { channel: string; direction: string; purpose: string; status: string; at: string; transport: string | null }[]>();
  const rows = await ctx.db
    .select({ appointmentId: s.communications.appointmentId, channel: s.communications.channel, direction: s.communications.direction, purpose: s.communications.purpose, status: s.communications.status, createdAt: s.communications.createdAt, transport: s.communications.transport })
    .from(s.communications)
    .where(and(eq(s.communications.practiceId, ctx.practiceId), inArray(s.communications.appointmentId, appointmentIds)))
    .orderBy(asc(s.communications.createdAt));
  const m = new Map<number, { channel: string; direction: string; purpose: string; status: string; at: string; transport: string | null }[]>();
  for (const r of rows) {
    const list = m.get(r.appointmentId!) ?? [];
    list.push({ channel: r.channel, direction: r.direction, purpose: r.purpose, status: r.status, at: r.createdAt.toISOString(), transport: r.transport });
    m.set(r.appointmentId!, list);
  }
  return m;
}

/** Base URL for links in patient messages: TOOTHFAIRY_PUBLIC_URL in production, else this request's host. */
export async function publicBaseUrl() {
  if (process.env.TOOTHFAIRY_PUBLIC_URL) return process.env.TOOTHFAIRY_PUBLIC_URL;
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3100";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}
