import "server-only";
import { and, asc, eq, gte, inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { schema as s } from "@/db";
import { conversationMessages, findConversation, patientsWithPhone } from "@/db/texting";
import { toE164 } from "@/lib/recall";
import type { Ctx } from "@/lib/session";

export type ThreadPatient = {
  id: number;
  name: string;
  firstName: string;
  chartNo: string;
  birthDate: string | null;
  textOk: boolean;
  next: { date: string; startMin: number; status: string } | null;
};

async function patientCard(ctx: Ctx, patientId: number): Promise<ThreadPatient | null> {
  const [p] = await ctx.db.select().from(s.patients).where(and(eq(s.patients.practiceId, ctx.practiceId), eq(s.patients.id, patientId)));
  if (!p) return null;
  const [next] = await ctx.db
    .select({ date: s.appointments.date, startMin: s.appointments.startMin, status: s.appointments.status })
    .from(s.appointments)
    .where(and(eq(s.appointments.patientId, p.id), gte(s.appointments.date, ctx.today), inArray(s.appointments.status, ["scheduled", "confirmed"])))
    .orderBy(asc(s.appointments.date), asc(s.appointments.startMin))
    .limit(1);
  return {
    id: p.id,
    name: `${p.preferredName && p.preferredName !== p.firstName ? `${p.firstName} "${p.preferredName}"` : p.firstName} ${p.lastName}`,
    firstName: p.preferredName ?? p.firstName,
    chartNo: p.chartNo,
    birthDate: p.birthDate,
    textOk: p.textOk,
    next: next ?? null,
  };
}

export async function conversationDetail(ctx: Ctx, conversationId: number) {
  const [conv] = await ctx.db.select().from(s.smsConversations).where(and(eq(s.smsConversations.practiceId, ctx.practiceId), eq(s.smsConversations.id, conversationId)));
  if (!conv) return null;
  const [messages, patient, matches] = await Promise.all([
    conversationMessages(ctx.db, ctx.practiceId, conv.id),
    conv.patientId ? patientCard(ctx, conv.patientId) : null,
    patientsWithPhone(ctx.db, ctx.practiceId, conv.phone),
  ]);
  return { conv, messages, patient, matches };
}

/** Opening Messages from a patient's chart: their existing conversation, or what a new one would go to. */
export async function conversationForPatient(ctx: Ctx, patientId: number) {
  const g = alias(s.patients, "g");
  const [row] = await ctx.db
    .select({ phone: s.patients.phone, gPhone: g.phone })
    .from(s.patients)
    .leftJoin(g, eq(g.id, s.patients.guarantorId))
    .where(and(eq(s.patients.practiceId, ctx.practiceId), eq(s.patients.id, patientId)));
  if (!row) return null;
  const phone = toE164(row.phone) ?? toE164(row.gPhone);
  const patient = await patientCard(ctx, patientId);
  const conv = phone ? await findConversation(ctx.db, ctx.practiceId, phone) : null;
  return { phone, patient, conversationId: conv?.lastMessageAt ? conv.id : null, optedOut: !!conv?.optedOutAt };
}
