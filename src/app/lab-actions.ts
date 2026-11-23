"use server";

import { and, eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { schema as s } from "@/db";
import * as lab from "@/db/lab";
import { plannedFor, type PlannedItem } from "@/db/followup";
import { completeChartEntries } from "@/app/actions";
import { isISODate } from "@/lib/dates";
import { ENCLOSURES } from "@/lib/lab";
import { audit, getContext, requirePermission } from "@/lib/session";

export type LabResult = { ok: true; id?: number; note?: string } | { ok: false; error: string };

function fail(e: unknown): LabResult {
  unstable_rethrow(e);
  if (e instanceof z.ZodError) return { ok: false, error: e.issues[0].message };
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

const id = z.number().int().positive();
const day = z.string().refine(isISODate, "Pick a date");
const optText = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);
const cents = z.number().int().min(0).max(10_000_000).nullish();

// ---------------------------------------------------------------- labs

const labInput = z.object({
  name: z.string().trim().min(1, "Give the lab a name").max(120),
  contact: optText(120),
  phone: optText(40),
  email: z.union([z.literal(""), z.email("That email doesn't look right")]).nullish().transform((v) => v || null),
  address: optText(300),
  website: optText(200),
  accountNo: optText(60),
  turnaroundDays: z.number().int().min(1, "Turnaround is at least a day").max(60),
  turnarounds: z.record(z.string().regex(/^D\d{4}$/, "Codes look like D2740"), z.number().int().min(1).max(60)),
  notes: optText(1000),
  active: z.boolean(),
});

/** Add a lab (no id) or change one. */
export async function saveLab(labId: number | null, input: z.input<typeof labInput>): Promise<LabResult> {
  try {
    const ctx = await requirePermission("schedule.edit");
    const v = labInput.parse(input);
    if (labId) {
      const [row] = await ctx.db.update(s.labs).set(v).where(and(eq(s.labs.practiceId, ctx.practiceId), eq(s.labs.id, id.parse(labId)))).returning({ id: s.labs.id });
      if (!row) throw new Error("Lab not found");
      await audit(ctx, "update", "lab", row.id, v);
      refresh();
      return { ok: true, id: row.id };
    }
    const [row] = await ctx.db.insert(s.labs).values({ ...v, practiceId: ctx.practiceId }).returning({ id: s.labs.id });
    await audit(ctx, "create", "lab", row.id, v);
    refresh();
    return { ok: true, id: row.id };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- cases

const rxInput = z.object({
  labId: id,
  providerId: id.nullable(),
  description: z.string().trim().min(1, "Describe the case, e.g. Zirconia crown #30").max(200),
  shade: optText(40),
  material: optText(80),
  enclosures: z.array(z.enum(ENCLOSURES)).max(ENCLOSURES.length),
  instructions: optText(2000),
  seatAppointmentId: id.nullable(),
});

const caseInput = rxInput.extend({
  patientId: id,
  entryIds: z.array(id).max(32),
  send: z.boolean(),
  sentOn: day.nullable(),
  dueOn: day.nullable(),
});

/** Write up a case for a patient's procedures; optionally mark it sent today. */
export async function createCase(input: z.input<typeof caseInput>): Promise<LabResult> {
  try {
    const ctx = await requirePermission("schedule.edit");
    const v = caseInput.parse(input);
    const newId = await lab.createLabCase(ctx.db, ctx.practiceId, ctx.user.id, { ...v, sentOn: v.send ? (v.sentOn ?? ctx.today) : null, dueOn: v.send ? v.dueOn : null }, ctx.today);
    await audit(ctx, "create", "lab_case", newId, { patientId: v.patientId, labId: v.labId, entryIds: v.entryIds, sent: v.send });
    refresh();
    return { ok: true, id: newId };
  } catch (e) {
    return fail(e);
  }
}

const editInput = rxInput.extend({ dueOn: day.nullable(), labCaseNo: optText(60), shipping: optText(120), costCents: cents, invoiceNo: optText(60) });

/** Change the prescription, lab, seat visit, due date or bill. A moved due date goes in the history. */
export async function updateCase(caseId: number, input: z.input<typeof editInput>): Promise<LabResult> {
  try {
    const ctx = await requirePermission("schedule.edit");
    const v = editInput.parse(input);
    const c = await lab.getCase(ctx.db, ctx.practiceId, id.parse(caseId));
    if (c.status === "cancelled") throw new Error("Reopen the case to change it");
    if (c.status !== "created" && v.labId !== c.labId) throw new Error("The case is already at that lab; cancel it and write a new one to change labs");
    const [labRow] = await ctx.db.select({ id: s.labs.id }).from(s.labs).where(and(eq(s.labs.practiceId, ctx.practiceId), eq(s.labs.id, v.labId)));
    if (!labRow) throw new Error("Lab not found");
    if (v.seatAppointmentId) {
      const [a] = await ctx.db.select({ id: s.appointments.id }).from(s.appointments).where(and(eq(s.appointments.practiceId, ctx.practiceId), eq(s.appointments.patientId, c.patientId), eq(s.appointments.id, v.seatAppointmentId)));
      if (!a) throw new Error("That visit isn't this patient's");
    }
    if (v.dueOn && c.sentOn && v.dueOn < c.sentOn) throw new Error("Due back can't be before it was sent");
    await ctx.db.update(s.labCases).set({ ...v, costCents: v.costCents ?? null }).where(eq(s.labCases.id, c.id));
    if ((v.dueOn ?? null) !== (c.dueOn ?? null)) {
      await ctx.db.insert(s.labCaseEvents).values({ labCaseId: c.id, kind: "due_changed", userId: ctx.user.id, note: `${c.dueOn ?? "none"} → ${v.dueOn ?? "none"}` });
    }
    await audit(ctx, "update", "lab_case", c.id, v);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function sendCase(caseId: number, input: { sentOn: string; dueOn: string | null; shipping: string | null; labCaseNo: string | null }): Promise<LabResult> {
  try {
    const ctx = await requirePermission("schedule.edit");
    const v = z.object({ sentOn: day, dueOn: day.nullable(), shipping: optText(120), labCaseNo: optText(60) }).parse(input);
    const r = await lab.markSent(ctx.db, ctx.practiceId, ctx.user.id, id.parse(caseId), v, ctx.today);
    await audit(ctx, "sent", "lab_case", caseId, { ...v, dueOn: r.dueOn });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function receiveCase(caseId: number, input: { receivedOn: string; note: string | null; costCents: number | null; invoiceNo: string | null }): Promise<LabResult> {
  try {
    const ctx = await requirePermission("schedule.edit");
    const v = z.object({ receivedOn: day, note: optText(500), costCents: cents, invoiceNo: optText(60) }).parse(input);
    await lab.markReceived(ctx.db, ctx.practiceId, ctx.user.id, id.parse(caseId), v, ctx.today);
    await audit(ctx, "received", "lab_case", caseId, v);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/**
 * Delivered. With `complete`, its still-planned procedures are completed too
 * (posting the charges), which needs chart permission; that happens first so a
 * refusal leaves the case as it was.
 */
export async function seatCase(caseId: number, seatedOn: string, complete: boolean): Promise<LabResult> {
  try {
    const ctx = await requirePermission("schedule.edit");
    const cid = id.parse(caseId);
    const date = day.parse(seatedOn);
    const c = await lab.getCase(ctx.db, ctx.practiceId, cid);
    if (c.status !== "received") throw new Error("Check the case in from the lab before seating it");
    let note: string | undefined;
    if (complete) {
      const d = await lab.labCaseDetail(ctx.db, ctx.practiceId, cid, ctx.today);
      const planned = (d?.items ?? []).filter((i) => i.status === "planned").map((i) => i.chartEntryId);
      if (planned.length) {
        const r = await completeChartEntries(planned);
        if (!r.ok) return r;
        note = `Completed ${planned.length} procedure${planned.length === 1 ? "" : "s"}.`;
      }
    }
    // completing the last procedure seats the case on its own (dated today)
    const now = await lab.getCase(ctx.db, ctx.practiceId, cid);
    if (now.status === "seated") {
      if (now.seatedOn !== date) await ctx.db.update(s.labCases).set({ seatedOn: date }).where(eq(s.labCases.id, cid));
    } else await lab.markSeated(ctx.db, ctx.practiceId, ctx.user.id, cid, date, ctx.today);
    await audit(ctx, "seated", "lab_case", cid, { seatedOn: date, complete });
    refresh();
    return { ok: true, note };
  } catch (e) {
    return fail(e);
  }
}

export async function cancelLabCase(caseId: number, reason: string | null): Promise<LabResult> {
  try {
    const ctx = await requirePermission("schedule.edit");
    const r = optText(300).parse(reason);
    await lab.cancelCase(ctx.db, ctx.practiceId, ctx.user.id, id.parse(caseId), r, ctx.today);
    await audit(ctx, "cancelled", "lab_case", caseId, { reason: r });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function reopenLabCase(caseId: number): Promise<LabResult> {
  try {
    const ctx = await requirePermission("schedule.edit");
    const status = await lab.reopenCase(ctx.db, ctx.practiceId, ctx.user.id, id.parse(caseId));
    await audit(ctx, "reopened", "lab_case", caseId, { status });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function remakeLabCase(caseId: number, reason: string): Promise<LabResult> {
  try {
    const ctx = await requirePermission("schedule.edit");
    const r = z.string().trim().min(1, "Say what was wrong, for the lab").max(300).parse(reason);
    const newId = await lab.remakeCase(ctx.db, ctx.practiceId, ctx.user.id, id.parse(caseId), r, ctx.today);
    await audit(ctx, "remake", "lab_case", caseId, { reason: r, newId });
    refresh();
    return { ok: true, id: newId };
  } catch (e) {
    return fail(e);
  }
}

export async function addCaseNote(caseId: number, note: string): Promise<LabResult> {
  try {
    const ctx = await requirePermission("schedule.edit");
    const n = z.string().trim().min(1, "Write a note").max(1000).parse(note);
    const c = await lab.getCase(ctx.db, ctx.practiceId, id.parse(caseId));
    await ctx.db.insert(s.labCaseEvents).values({ labCaseId: c.id, kind: "note", userId: ctx.user.id, note: n });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- for the new-case form

export type CaseFormData = {
  planned: (PlannedItem & { onCaseId: number | null })[];
  upcoming: { id: number; date: string; startMin: number; reason: string | null }[];
};

/** A patient's planned procedures (marking ones already on a case) and upcoming visits. */
export async function caseFormData(patientId: number): Promise<CaseFormData> {
  const ctx = await getContext();
  if (!ctx.can("schedule.view")) return { planned: [], upcoming: [] };
  const pid = id.parse(patientId);
  const planned = await plannedFor(ctx.db, ctx.practiceId, pid, ctx.today);
  const taken = await lab.entriesOnOpenCases(ctx.db, ctx.practiceId, planned.map((p) => p.id));
  const upcoming = await ctx.db
    .select({ id: s.appointments.id, date: s.appointments.date, startMin: s.appointments.startMin, reason: s.appointments.reason, status: s.appointments.status })
    .from(s.appointments)
    .where(and(eq(s.appointments.practiceId, ctx.practiceId), eq(s.appointments.patientId, pid)));
  return {
    planned: planned.map((p) => ({ ...p, onCaseId: taken.find((t) => t.chartEntryId === p.id)?.caseId ?? null })),
    upcoming: upcoming
      .filter((a) => a.date >= ctx.today && ["scheduled", "confirmed", "arrived", "seated"].includes(a.status))
      .sort((a, b) => a.date.localeCompare(b.date) || a.startMin - b.startMin)
      .map((a) => ({ id: a.id, date: a.date, startMin: a.startMin, reason: a.reason })),
  };
}
