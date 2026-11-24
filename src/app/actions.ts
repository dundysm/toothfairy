"use server";

import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { refresh } from "next/cache";
import { redirect, unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { schema as s } from "@/db";
import { assertOpen, audit, requirePermission, type Ctx } from "@/lib/session";
import { isISODate } from "@/lib/dates";
import { isValidTooth, normalizeSurfaces, quadrantOf } from "@/lib/teeth";
import { searchPatients } from "@/server/queries";
import { estimateEntries } from "@/server/plans";
import { attachToAppointment } from "@/db/followup";
import { releaseEntry, seatFinishedCases } from "@/db/lab";
import { syncRecalls } from "@/db/recall-setup";

/*
 * Every action: resolve context (tenant + actor), validate input, verify the
 * referenced rows belong to this practice, mutate, audit, refresh.
 */

export type ActionResult = { ok: true; id?: number } | { ok: false; error: string };

const id = z.coerce.number().int().positive();
const optStr = z
  .string()
  .trim()
  .transform((v) => (v === "" ? null : v))
  .nullable()
  .optional();
const isoDate = z.string().refine(isISODate, "Invalid date");

function fd(form: FormData) {
  return Object.fromEntries(form.entries());
}

async function ownPatient(ctx: Ctx, patientId: number) {
  const [p] = await ctx.db
    .select()
    .from(s.patients)
    .where(and(eq(s.patients.practiceId, ctx.practiceId), eq(s.patients.id, patientId)));
  if (!p) throw new Error("Patient not found");
  return p;
}

async function owns(ctx: Ctx, table: typeof s.operatories | typeof s.providers | typeof s.procedureCodes, rowId: number) {
  const [r] = await ctx.db
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.practiceId, ctx.practiceId), eq(table.id, rowId)));
  if (!r) throw new Error("Not found");
}

function fail(e: unknown): ActionResult {
  unstable_rethrow(e); // let redirect-to-login through
  if (e instanceof z.ZodError) return { ok: false, error: e.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

// ---------------------------------------------------------------- patients

const patientInput = z.object({
  firstName: z.string().trim().min(1, "Required"),
  lastName: z.string().trim().min(1, "Required"),
  preferredName: optStr,
  birthDate: z.union([isoDate, z.literal("")]).transform((v) => v || null),
  sex: z.enum(["F", "M", "X", "U"]).default("U"),
  phone: optStr,
  email: z.union([z.string().trim().email(), z.literal("")]).transform((v) => v || null),
  address1: optStr,
  city: optStr,
  state: optStr,
  zip: optStr,
  primaryProviderId: z.union([id, z.literal("")]).transform((v) => (v === "" ? null : v)),
  guarantorId: z.union([id, z.literal("")]).transform((v) => (v === "" ? null : v)),
  medicalAlerts: optStr,
  allergies: optStr,
  notes: optStr,
  // checkboxes: present = checked
  contactPref: z.enum(["", "text", "email", "phone"]).default("").transform((v) => (v === "" ? null : v)),
  textOk: z.literal("on").optional().transform((v) => v === "on"),
  emailOk: z.literal("on").optional().transform((v) => v === "on"),
  statementByEmail: z.literal("on").optional().transform((v) => v === "on"),
  statementByText: z.literal("on").optional().transform((v) => v === "on"),
  noFinanceCharges: z.literal("on").optional().transform((v) => v === "on"),
});

export async function createPatient(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  let newId: number;
  try {
    const ctx = await requirePermission("patients.edit");
    const input = patientInput.parse(fd(form));
    if (input.guarantorId) {
      const g = await ownPatient(ctx, input.guarantorId);
      input.guarantorId = g.guarantorId ?? g.id; // always attach to the family's head of account
    }
    if (input.primaryProviderId) await owns(ctx, s.providers, input.primaryProviderId);

    newId = await ctx.db.transaction(async (tx) => {
      const [{ next }] = await tx
        .select({ next: sql<string>`(coalesce(max(nullif(regexp_replace(${s.patients.chartNo}, '\\D', '', 'g'), '')::int), 1000) + 1)::text` })
        .from(s.patients)
        .where(eq(s.patients.practiceId, ctx.practiceId));
      const [p] = await tx
        .insert(s.patients)
        .values({ ...input, practiceId: ctx.practiceId, chartNo: next })
        .returning();
      if (!input.guarantorId) await tx.update(s.patients).set({ guarantorId: p.id }).where(eq(s.patients.id, p.id));
      return p.id;
    });
    await audit(ctx, "create", "patient", newId);
  } catch (e) {
    return fail(e);
  }
  redirect(`/patients/${newId}`);
}

export async function updatePatient(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  try {
    const ctx = await requirePermission("patients.edit");
    const patientId = id.parse(form.get("id"));
    const before = await ownPatient(ctx, patientId);
    const input = patientInput.omit({ guarantorId: true }).parse(fd(form));
    if (input.primaryProviderId) await owns(ctx, s.providers, input.primaryProviderId);
    await ctx.db.update(s.patients).set(input).where(eq(s.patients.id, patientId));
    const changed = Object.fromEntries(
      Object.entries(input).filter(([k, v]) => (before as Record<string, unknown>)[k] !== v).map(([k]) => [k, true]),
    );
    await audit(ctx, "update", "patient", patientId, { fields: Object.keys(changed) });
    refresh();
    return { ok: true, id: patientId };
  } catch (e) {
    return fail(e);
  }
}

/** Typeahead for the booking dialog. */
export async function findPatients(q: string) {
  const ctx = await requirePermission("patients.view");
  if (q.trim().length < 2) return [];
  return searchPatients(ctx, q, 12);
}

// ---------------------------------------------------------------- schedule

const apptInput = z.object({
  patientId: id,
  operatoryId: id,
  providerId: id,
  date: isoDate,
  startMin: z.coerce.number().int().min(0).max(24 * 60 - 5),
  durationMin: z.coerce.number().int().min(5).max(8 * 60),
  reason: optStr,
  note: optStr,
  recallTypeId: z.union([id, z.literal(""), z.null()]).optional().transform((v) => (v ? v : null)),
});

async function assertNoOverlap(ctx: Ctx, a: z.infer<typeof apptInput>, excludeId?: number) {
  const clash = await ctx.db
    .select({ id: s.appointments.id })
    .from(s.appointments)
    .where(
      and(
        eq(s.appointments.practiceId, ctx.practiceId),
        eq(s.appointments.operatoryId, a.operatoryId),
        eq(s.appointments.date, a.date),
        sql`${s.appointments.status} not in ('cancelled','broken')`,
        sql`${s.appointments.startMin} < ${a.startMin + a.durationMin}`,
        sql`${s.appointments.startMin} + ${s.appointments.durationMin} > ${a.startMin}`,
        excludeId ? sql`${s.appointments.id} <> ${excludeId}` : undefined,
      ),
    )
    .limit(1);
  if (clash.length) throw new Error("That chair is already booked at that time");
}

const bookExtras = z.object({
  entryIds: z.array(id).max(40).optional(), // planned procedures to do at this visit
  asap: z.boolean().optional(), // patient would take an earlier time
});

export async function bookAppointment(input: z.input<typeof apptInput> & z.input<typeof bookExtras>): Promise<ActionResult> {
  try {
    const ctx = await requirePermission("schedule.edit");
    const a = apptInput.parse(input);
    const extra = bookExtras.parse({ entryIds: input.entryIds, asap: input.asap });
    await ownPatient(ctx, a.patientId);
    await owns(ctx, s.operatories, a.operatoryId);
    await owns(ctx, s.providers, a.providerId);
    if (a.recallTypeId) {
      const [t] = await ctx.db.select({ id: s.recallTypes.id }).from(s.recallTypes).where(and(eq(s.recallTypes.practiceId, ctx.practiceId), eq(s.recallTypes.id, a.recallTypeId)));
      if (!t) throw new Error("Recall type not found");
    }
    await assertNoOverlap(ctx, a);
    const row = await ctx.db.transaction(async (tx) => {
      const [r] = await tx
        .insert(s.appointments)
        .values({ ...a, practiceId: ctx.practiceId, ...(extra.asap ? { asap: true, asapSince: new Date() } : {}) })
        .returning();
      if (extra.entryIds?.length) await attachToAppointment(tx, ctx.practiceId, r.id, extra.entryIds, ctx.today);
      return r;
    });
    await audit(ctx, "create", "appointment", row.id, { date: a.date, startMin: a.startMin, entryIds: extra.entryIds, asap: extra.asap });
    refresh();
    return { ok: true, id: row.id };
  } catch (e) {
    return fail(e);
  }
}

export async function moveAppointment(input: { id: number; operatoryId: number; startMin: number; date: string }): Promise<ActionResult> {
  try {
    const ctx = await requirePermission("schedule.edit");
    const apptId = id.parse(input.id);
    const [cur] = await ctx.db
      .select()
      .from(s.appointments)
      .where(and(eq(s.appointments.practiceId, ctx.practiceId), eq(s.appointments.id, apptId)));
    if (!cur) throw new Error("Appointment not found");
    const next = apptInput.parse({ ...cur, operatoryId: input.operatoryId, startMin: input.startMin, date: input.date });
    await owns(ctx, s.operatories, next.operatoryId);
    await assertNoOverlap(ctx, next, apptId);
    await ctx.db
      .update(s.appointments)
      .set({ operatoryId: next.operatoryId, startMin: next.startMin, date: next.date })
      .where(eq(s.appointments.id, apptId));
    await audit(ctx, "move", "appointment", apptId, { from: { op: cur.operatoryId, start: cur.startMin, date: cur.date }, to: input });
    refresh();
    return { ok: true, id: apptId };
  } catch (e) {
    return fail(e);
  }
}

const statusEnum = z.enum(s.appointmentStatus.enumValues);

export async function setAppointmentStatus(apptId: number, status: string): Promise<ActionResult> {
  try {
    const ctx = await requirePermission("schedule.edit");
    const st = statusEnum.parse(status);
    const res = await ctx.db
      .update(s.appointments)
      .set({ status: st })
      .where(and(eq(s.appointments.practiceId, ctx.practiceId), eq(s.appointments.id, id.parse(apptId))))
      .returning({ id: s.appointments.id });
    if (!res.length) throw new Error("Appointment not found");
    await audit(ctx, "status", "appointment", apptId, { status: st });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- chart

const chartInput = z.object({
  patientId: id,
  procedureCodeId: id,
  status: z.enum(s.chartStatus.enumValues),
  tooth: optStr,
  surfaces: optStr,
  area: optStr,
  providerId: z.union([id, z.literal(""), z.null()]).optional().transform((v) => (v ? v : null)),
  note: optStr,
  // planned work: which plan; "new" starts one; omitted = the newest open plan (or a new one)
  treatmentPlanId: z.union([id, z.literal("new"), z.null()]).optional(),
});

/** Pick (or create) the plan a newly planned procedure belongs to. */
async function resolvePlan(ctx: Ctx, patientId: number, want: number | "new" | null | undefined) {
  if (typeof want === "number") {
    const [p] = await ctx.db
      .select()
      .from(s.treatmentPlans)
      .where(and(eq(s.treatmentPlans.practiceId, ctx.practiceId), eq(s.treatmentPlans.id, want), eq(s.treatmentPlans.patientId, patientId)));
    if (!p) throw new Error("Treatment plan not found");
    if (p.status !== "proposed") throw new Error(`That plan is ${p.status}; add to a proposed plan or start a new one`);
    return p.id;
  }
  if (want !== "new") {
    const [open] = await ctx.db
      .select({ id: s.treatmentPlans.id })
      .from(s.treatmentPlans)
      .where(and(eq(s.treatmentPlans.practiceId, ctx.practiceId), eq(s.treatmentPlans.patientId, patientId), eq(s.treatmentPlans.status, "proposed")))
      .orderBy(desc(s.treatmentPlans.createdAt))
      .limit(1);
    if (open) return open.id;
  }
  const [created] = await ctx.db.insert(s.treatmentPlans).values({ practiceId: ctx.practiceId, patientId }).returning({ id: s.treatmentPlans.id });
  await audit(ctx, "create", "treatment_plan", created.id, { patientId });
  return created.id;
}

/** Close plans whose procedures are all done. */
async function closeFinishedPlans(ctx: Ctx, planIds: number[]) {
  for (const planId of new Set(planIds)) {
    const [{ open }] = await ctx.db
      .select({ open: sql<number>`count(*)::int` })
      .from(s.chartEntries)
      .where(and(eq(s.chartEntries.treatmentPlanId, planId), eq(s.chartEntries.status, "planned")));
    if (open === 0) {
      await ctx.db.update(s.treatmentPlans).set({ status: "completed" }).where(and(eq(s.treatmentPlans.id, planId), sql`${s.treatmentPlans.status} in ('proposed','accepted')`));
    }
  }
}

export async function addChartEntry(input: z.input<typeof chartInput>): Promise<ActionResult> {
  try {
    const ctx = await requirePermission("chart.edit");
    const c = chartInput.parse(input);
    const patient = await ownPatient(ctx, c.patientId);
    const [code] = await ctx.db
      .select()
      .from(s.procedureCodes)
      .where(and(eq(s.procedureCodes.practiceId, ctx.practiceId), eq(s.procedureCodes.id, c.procedureCodeId)));
    if (!code) throw new Error("Unknown procedure code");
    if (c.providerId) await owns(ctx, s.providers, c.providerId);

    // validate against how the code is charted
    let tooth: string | null = null;
    let surfaces: string | null = null;
    let area: "UR" | "UL" | "LL" | "LR" | "U" | "L" | null = null as "UR" | "UL" | "LL" | "LR" | "U" | "L" | null;
    if (code.treatmentArea === "tooth" || code.treatmentArea === "surface") {
      if (!c.tooth || !isValidTooth(c.tooth)) throw new Error(`${code.code} needs a tooth`);
      tooth = c.tooth;
    }
    if (code.treatmentArea === "surface") {
      surfaces = normalizeSurfaces(c.surfaces);
      if (!surfaces) throw new Error(`${code.code} needs at least one surface`);
    }
    if (code.treatmentArea === "quadrant") {
      const q = c.area ?? (c.tooth ? quadrantOf(c.tooth) : null);
      if (!q || !["UR", "UL", "LL", "LR"].includes(q)) throw new Error(`${code.code} needs a quadrant`);
      area = q as typeof area;
    }
    if (code.treatmentArea === "arch") {
      const a = c.area ?? (c.tooth ? (quadrantOf(c.tooth)?.startsWith("U") ? "U" : "L") : null);
      if (a !== "U" && a !== "L") throw new Error(`${code.code} needs an arch`);
      area = a;
    }
    if (code.category === "condition" && (c.status === "planned" || c.status === "completed")) {
      throw new Error("Conditions are findings — chart them as a condition");
    }

    const [fee] = await ctx.db
      .select({ amountCents: s.fees.amountCents })
      .from(s.fees)
      .where(and(eq(s.fees.procedureCodeId, code.id), eq(s.fees.feeScheduleId, ctx.practice.defaultFeeScheduleId ?? -1)));
    const feeCents = code.category === "condition" || c.status === "existing" ? 0 : (fee?.amountCents ?? 0);
    const providerId = c.providerId ?? patient.primaryProviderId;
    const treatmentPlanId = c.status === "planned" ? await resolvePlan(ctx, patient.id, c.treatmentPlanId) : null;

    const entryId = await ctx.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(s.chartEntries)
        .values({
          practiceId: ctx.practiceId,
          patientId: patient.id,
          procedureCodeId: code.id,
          tooth,
          surfaces,
          area,
          status: c.status,
          providerId,
          feeCents,
          treatmentPlanId,
          note: c.note,
          completedOn: c.status === "completed" ? ctx.today : null,
        })
        .returning();
      if (c.status === "completed" && feeCents) {
        assertOpen(ctx, ctx.today);
        await tx.insert(s.ledgerEntries).values({
          practiceId: ctx.practiceId,
          patientId: patient.id,
          guarantorId: patient.guarantorId ?? patient.id,
          kind: "charge",
          amountCents: feeCents,
          postedOn: ctx.today,
          description: describe(code.code, code.description, tooth, surfaces, area),
          providerId,
          chartEntryId: row.id,
          createdBy: ctx.user.id,
        });
      }
      return row.id;
    });
    if (c.status === "completed" && feeCents) {
      const snap = (await estimateEntries(ctx, patient.id, [entryId])).get(entryId);
      if (snap) await ctx.db.update(s.chartEntries).set({ insEstimateCents: snap.ins, dedAppliedCents: snap.ded }).where(eq(s.chartEntries.id, entryId));
    }
    if (c.status === "completed") await syncRecalls(ctx.db, ctx.practiceId, [patient.id], ctx.today);
    await audit(ctx, "create", "chart_entry", entryId, { code: code.code, status: c.status, tooth, surfaces, area, treatmentPlanId });
    refresh();
    return { ok: true, id: entryId };
  } catch (e) {
    return fail(e);
  }
}

function describe(code: string, desc: string, tooth: string | null, surfaces: string | null, area: string | null) {
  const where = [tooth ? `#${tooth}` : null, surfaces, area].filter(Boolean).join(" ");
  return `${code} ${desc}${where ? ` (${where})` : ""}`;
}

/** Planned -> completed: stamps today's date and posts the charge to the family ledger. */
export async function completeChartEntries(entryIds: number[]): Promise<ActionResult> {
  try {
    const ctx = await requirePermission("chart.edit");
    const ids = z.array(id).min(1).parse(entryIds);
    const rows = await ctx.db
      .select({ entry: s.chartEntries, code: s.procedureCodes, patient: s.patients })
      .from(s.chartEntries)
      .innerJoin(s.procedureCodes, eq(s.procedureCodes.id, s.chartEntries.procedureCodeId))
      .innerJoin(s.patients, eq(s.patients.id, s.chartEntries.patientId))
      .where(and(eq(s.chartEntries.practiceId, ctx.practiceId), inArray(s.chartEntries.id, ids)));
    if (rows.length !== ids.length) throw new Error("Some procedures were not found");
    if (rows.some((r) => r.entry.status !== "planned")) throw new Error("Only planned procedures can be completed");
    if (rows.some((r) => r.entry.feeCents)) assertOpen(ctx, ctx.today);

    // snapshot insurance estimates before completing (per patient, in plan order)
    const snaps = new Map<number, { ins: number; ded: number }>();
    for (const pid of new Set(rows.map((r) => r.patient.id))) {
      const m = await estimateEntries(ctx, pid, rows.filter((r) => r.patient.id === pid).map((r) => r.entry.id));
      for (const [k, v] of m) snaps.set(k, v);
    }

    await ctx.db.transaction(async (tx) => {
      for (const { entry, code, patient } of rows) {
        const snap = snaps.get(entry.id);
        await tx
          .update(s.chartEntries)
          .set({ status: "completed", completedOn: ctx.today, insEstimateCents: snap?.ins ?? null, dedAppliedCents: snap?.ded ?? null })
          .where(eq(s.chartEntries.id, entry.id));
        if (entry.feeCents) {
          await tx.insert(s.ledgerEntries).values({
            practiceId: ctx.practiceId,
            patientId: patient.id,
            guarantorId: patient.guarantorId ?? patient.id,
            kind: "charge",
            amountCents: entry.feeCents,
            postedOn: ctx.today,
            description: describe(code.code, code.description, entry.tooth, entry.surfaces, entry.area),
            providerId: entry.providerId,
            chartEntryId: entry.id,
            createdBy: ctx.user.id,
          });
        }
      }
    });
    for (const r of rows) await audit(ctx, "complete", "chart_entry", r.entry.id, { code: r.code.code, insEstimateCents: snaps.get(r.entry.id)?.ins });
    await closeFinishedPlans(ctx, rows.map((r) => r.entry.treatmentPlanId).filter((x): x is number => x != null));
    await syncRecalls(ctx.db, ctx.practiceId, [...new Set(rows.map((r) => r.patient.id))], ctx.today);
    for (const caseId of await seatFinishedCases(ctx.db, ctx.practiceId, ctx.user.id, ids, ctx.today)) await audit(ctx, "seated", "lab_case", caseId, { auto: true });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Remove a finding / planned / existing entry. Completed work is financial history — reverse it in the ledger instead. */
export async function deleteChartEntry(entryId: number): Promise<ActionResult> {
  try {
    const ctx = await requirePermission("chart.edit");
    const [row] = await ctx.db
      .select()
      .from(s.chartEntries)
      .where(and(eq(s.chartEntries.practiceId, ctx.practiceId), eq(s.chartEntries.id, id.parse(entryId))));
    if (!row) throw new Error("Not found");
    if (row.status === "completed") throw new Error("Completed procedures can't be deleted — reverse the charge in the ledger");
    await releaseEntry(ctx.db, ctx.practiceId, row.id);
    await ctx.db.delete(s.chartEntries).where(eq(s.chartEntries.id, row.id));
    await audit(ctx, "delete", "chart_entry", row.id, row);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- ledger

/** Ledger is append-only: a mistake is corrected with an equal and opposite entry. */
export async function reverseLedgerEntry(entryId: number): Promise<ActionResult> {
  try {
    const ctx = await requirePermission("ledger.reverse");
    const [row] = await ctx.db
      .select()
      .from(s.ledgerEntries)
      .where(and(eq(s.ledgerEntries.practiceId, ctx.practiceId), eq(s.ledgerEntries.id, id.parse(entryId))));
    if (!row) throw new Error("Not found");
    if (row.reversesId) throw new Error("This entry is itself a reversal");
    if (row.claimId) throw new Error(`This came from claim #${row.claimId} — open the claim and use Undo payment`);
    if (row.paymentId) throw new Error(`This is part of payment #${row.paymentId} — void the payment instead`);
    assertOpen(ctx, ctx.today);
    const [already] = await ctx.db.select({ id: s.ledgerEntries.id }).from(s.ledgerEntries).where(eq(s.ledgerEntries.reversesId, row.id));
    if (already) throw new Error("Already reversed");

    const revId = await ctx.db.transaction(async (tx) => {
      const [rev] = await tx
        .insert(s.ledgerEntries)
        .values({
          practiceId: ctx.practiceId,
          patientId: row.patientId,
          guarantorId: row.guarantorId,
          kind: row.kind,
          amountCents: -row.amountCents,
          postedOn: ctx.today,
          description: `Reversal: ${row.description}`,
          method: row.method,
          providerId: row.providerId,
          chartEntryId: row.chartEntryId,
          paymentPlanId: row.paymentPlanId, // a reversed plan interest / late fee comes off the plan too
          chargeRunId: row.chargeRunId,
          reversesId: row.id,
          createdBy: ctx.user.id,
        })
        .returning();
      // reversing a procedure charge puts the procedure back to planned
      if (row.kind === "charge" && row.chartEntryId) {
        const [ce] = await tx
          .update(s.chartEntries)
          .set({ status: "planned", completedOn: null, insEstimateCents: null, dedAppliedCents: null })
          .where(eq(s.chartEntries.id, row.chartEntryId))
          .returning({ planId: s.chartEntries.treatmentPlanId });
        if (ce?.planId) {
          // a completed plan has open work again: back to accepted if it was signed, else proposed
          await tx
            .update(s.treatmentPlans)
            .set({ status: sql`case when ${s.treatmentPlans.signature} is not null then 'accepted' else 'proposed' end` })
            .where(and(eq(s.treatmentPlans.id, ce.planId), eq(s.treatmentPlans.status, "completed")));
        }
      }
      return rev.id;
    });
    await audit(ctx, "reverse", "ledger_entry", row.id, { reversalId: revId });
    refresh();
    return { ok: true, id: revId };
  } catch (e) {
    return fail(e);
  }
}
