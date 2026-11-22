import { createHash } from "node:crypto";
import { and, asc, eq, gt, inArray, notInArray, sql } from "drizzle-orm";
import * as s from "./schema";
import { ensureRecallDefaults, syncRecalls, type AnyDb } from "./recall-setup";
import { readTable } from "../lib/csv";
import { addDays } from "../lib/dates";
import { ageAccount } from "../lib/aging";
import type { EntityKey } from "../lib/import/fields";
import { buildPlan, type Existing, type ParsedFile, type Plan } from "../lib/import/plan";

/*
 * Import writer: applies a Plan (src/lib/import/plan.ts) in one transaction,
 * records every created row in import_links, and can undo a batch until the
 * practice starts working on what it brought in.
 */

const COLORS = ["#4f7cff", "#9b59ff", "#18a999", "#e08a1e", "#d6456b", "#3b9b3b", "#8a6d3b", "#2b8fbf"];
const SOURCE_LABEL: Record<string, string> = { dentrix: "Dentrix" };

type Link = { entity: string; externalId: string | null; localId: number };

async function insertReturning<T extends Record<string, unknown>>(tx: AnyDb, table: Parameters<AnyDb["insert"]>[0], rows: T[], chunk = 400): Promise<number[]> {
  const ids: number[] = [];
  for (let i = 0; i < rows.length; i += chunk) {
    // multi-row INSERT ... RETURNING comes back in VALUES order in PostgreSQL
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res = (await tx.insert(table).values(rows.slice(i, i + chunk) as any).returning({ id: (table as any).id })) as { id: number }[];
    ids.push(...res.map((r) => r.id));
  }
  return ids;
}

export async function loadExisting(db: AnyDb, practiceId: number): Promise<Existing> {
  const [provs, codes, pats, links] = await Promise.all([
    db.select({ abbr: s.providers.abbr }).from(s.providers).where(eq(s.providers.practiceId, practiceId)),
    db.select({ code: s.procedureCodes.code }).from(s.procedureCodes).where(eq(s.procedureCodes.practiceId, practiceId)),
    db.select({ chartNo: s.patients.chartNo }).from(s.patients).where(eq(s.patients.practiceId, practiceId)),
    db
      .select({ entity: s.importLinks.entity, externalId: s.importLinks.externalId })
      .from(s.importLinks)
      .where(and(eq(s.importLinks.practiceId, practiceId), inArray(s.importLinks.entity, ["patients", "providers"]))),
  ]);
  return {
    providerAbbrs: provs.map((p) => p.abbr),
    codes: codes.map((c) => c.code),
    chartNos: pats.map((p) => p.chartNo),
    importedPatients: links.filter((l) => l.entity === "patients" && l.externalId).map((l) => l.externalId!),
    importedProviders: links.filter((l) => l.entity === "providers" && l.externalId).map((l) => l.externalId!),
  };
}

export async function loadBatchFiles(db: AnyDb, batchId: number) {
  const rows = await db.select().from(s.importFiles).where(eq(s.importFiles.batchId, batchId));
  const files: Partial<Record<EntityKey, ParsedFile>> = {};
  for (const f of rows) {
    const t = readTable(f.content);
    files[f.entity as EntityKey] = { headers: t.headers, rows: t.rows, mapping: f.mapping };
  }
  return files;
}

export async function planBatch(db: AnyDb, practiceId: number, batchId: number, today: string): Promise<Plan> {
  const [files, existing] = await Promise.all([loadBatchFiles(db, batchId), loadExisting(db, practiceId)]);
  return buildPlan(files, existing, today);
}

/** The parts of a plan worth keeping on the batch (not every record). */
export function summarize(plan: Plan) {
  return {
    ledgerMode: plan.ledgerMode,
    counts: plan.counts,
    errors: plan.errors,
    warnings: plan.warnings,
    totals: {
      providers: plan.providers.filter((p) => !p.matchesExisting).length,
      patients: plan.patients.length,
      families: new Set(plan.patients.map((p) => p.guarantorExt)).size,
      coverage: plan.coverage.length,
      newCodes: plan.codes.filter((c) => c.isNew).length,
      procedures: plan.procedures.length,
      appointments: plan.appointments.length,
      ledger: plan.ledger.length,
      balances: plan.balances.length,
      recalls: plan.recalls.length,
      notes: plan.notes.length,
      arCents: plan.ledgerMode === "history" ? plan.ledger.reduce((a, l) => a + l.amountCents, 0) : plan.balances.reduce((a, b) => a + b.current + b.d31 + b.d61 + b.d91, 0),
    },
  };
}

export type ImportUser = { id: number; name: string };

export async function runImport(db: AnyDb, practiceId: number, batchId: number, user: ImportUser, today: string) {
  const [batch] = await db.select().from(s.importBatches).where(and(eq(s.importBatches.practiceId, practiceId), eq(s.importBatches.id, batchId)));
  if (!batch) throw new Error("Import not found");
  if (batch.status !== "draft") throw new Error(`This import is already ${batch.status}`);
  const plan = await planBatch(db, practiceId, batchId, today);
  if (plan.errors.length) throw new Error(`Fix the ${plan.errors.length} problem${plan.errors.length === 1 ? "" : "s"} found by Check first`);
  if (!plan.patients.length && !plan.providers.length && !plan.codes.length) throw new Error("There's nothing to import yet");
  const cutover = batch.options.cutoverDate || today;
  const source = SOURCE_LABEL[batch.source] ?? batch.source;

  return db.transaction(async (tx) => {
    const links: Link[] = [];
    const link = (entity: string, localId: number, externalId: string | null = null) => links.push({ entity, localId, externalId });
    const [practice] = await tx.select().from(s.practices).where(eq(s.practices.id, practiceId));
    const prior = { closedThrough: practice.closedThrough, defaultFeeScheduleId: practice.defaultFeeScheduleId };

    // ---- location (a fresh practice has none)
    let [loc] = await tx.select().from(s.locations).where(eq(s.locations.practiceId, practiceId)).orderBy(asc(s.locations.id)).limit(1);
    if (!loc) {
      [loc] = await tx.insert(s.locations).values({ practiceId, name: "Main Office", phone: practice.phone }).returning();
      link("locations", loc.id);
    }

    // ---- providers: link to existing by ID, else create
    const existingProvs = await tx.select().from(s.providers).where(eq(s.providers.practiceId, practiceId));
    const provByExt = new Map<string, number>(existingProvs.map((p) => [p.abbr.toUpperCase(), p.id]));
    const earlier = await tx
      .select({ entity: s.importLinks.entity, externalId: s.importLinks.externalId, localId: s.importLinks.localId })
      .from(s.importLinks)
      .where(and(eq(s.importLinks.practiceId, practiceId), inArray(s.importLinks.entity, ["patients", "providers"])));
    for (const l of earlier.filter((l) => l.entity === "providers" && l.externalId)) provByExt.set(l.externalId!.toUpperCase(), l.localId);
    let colorIdx = existingProvs.length;
    for (const p of plan.providers) {
      const key = p.ext.toUpperCase();
      if (provByExt.has(key)) continue;
      const [row] = await tx
        .insert(s.providers)
        .values({ practiceId, kind: p.kind, firstName: p.firstName, lastName: p.lastName, abbr: key.slice(0, 12), npi: p.npi, color: COLORS[colorIdx++ % COLORS.length] })
        .returning({ id: s.providers.id });
      provByExt.set(key, row.id);
      link("providers", row.id, p.ext);
    }
    const anyProvider = provByExt.values().next().value as number | undefined;

    // ---- codes + fees
    let feeScheduleId = practice.defaultFeeScheduleId;
    if (!feeScheduleId) {
      const [fs] = await tx.insert(s.feeSchedules).values({ practiceId, name: "Standard (UCR)" }).returning({ id: s.feeSchedules.id });
      feeScheduleId = fs.id;
      link("fee_schedules", fs.id);
      await tx.update(s.practices).set({ defaultFeeScheduleId: fs.id }).where(eq(s.practices.id, practiceId));
    }
    const newCodes = plan.codes.filter((c) => c.isNew);
    const newCodeIds = await insertReturning(
      tx,
      s.procedureCodes,
      newCodes.map((c) => ({ practiceId, code: c.code, description: c.description, abbr: c.abbr.slice(0, 12), category: c.category, treatmentArea: c.area, defaultMinutes: 30 })),
    );
    newCodeIds.forEach((idv, i) => link("procedure_codes", idv, newCodes[i].code));
    const allCodes = await tx.select({ id: s.procedureCodes.id, code: s.procedureCodes.code }).from(s.procedureCodes).where(eq(s.procedureCodes.practiceId, practiceId));
    const codeId = new Map(allCodes.map((c) => [c.code, c.id]));
    const haveFee = new Set(
      (await tx.select({ codeId: s.fees.procedureCodeId }).from(s.fees).where(eq(s.fees.feeScheduleId, feeScheduleId))).map((f) => f.codeId),
    );
    const feeRows = plan.codes.filter((c) => c.feeCents != null && !haveFee.has(codeId.get(c.code)!)).map((c) => ({ feeScheduleId: feeScheduleId!, procedureCodeId: codeId.get(c.code)!, amountCents: c.feeCents! }));
    (await insertReturning(tx, s.fees, feeRows)).forEach((idv) => link("fees", idv));
    const keptFees = plan.codes.filter((c) => c.feeCents != null && haveFee.has(codeId.get(c.code)!)).length;

    // ---- operatories
    const existingOps = await tx.select().from(s.operatories).where(eq(s.operatories.practiceId, practiceId));
    const opByName = new Map(existingOps.map((o) => [o.name.toLowerCase(), o.id]));
    let sort = existingOps.length;
    for (const name of plan.operatories) {
      if (opByName.has(name.toLowerCase())) continue;
      const [row] = await tx.insert(s.operatories).values({ practiceId, locationId: loc.id, name, sort: ++sort }).returning({ id: s.operatories.id });
      opByName.set(name.toLowerCase(), row.id);
      link("operatories", row.id, name);
    }

    // ---- patients (then point each at their family's guarantor)
    const patByExt = new Map<string, number>();
    for (const l of earlier.filter((l) => l.entity === "patients" && l.externalId)) patByExt.set(l.externalId!, l.localId);
    const patIds = await insertReturning(
      tx,
      s.patients,
      plan.patients.map((p) => ({
        practiceId,
        chartNo: p.chartNo,
        firstName: p.firstName,
        lastName: p.lastName,
        preferredName: p.preferredName,
        birthDate: p.birthDate,
        sex: p.sex,
        phone: p.phone,
        email: p.email,
        address1: p.address1,
        city: p.city,
        state: p.state,
        zip: p.zip,
        primaryProviderId: p.providerExt ? (provByExt.get(p.providerExt) ?? null) : null,
        status: p.status,
        medicalAlerts: p.medicalAlerts,
        allergies: p.allergies,
        notes: p.notes,
        textOk: p.textOk,
        emailOk: true,
      })),
    );
    patIds.forEach((idv, i) => {
      patByExt.set(plan.patients[i].ext, idv);
      link("patients", idv, plan.patients[i].ext);
    });
    const byGuarantor = new Map<number, number[]>();
    for (const p of plan.patients) {
      const g = patByExt.get(p.guarantorExt)!;
      byGuarantor.set(g, [...(byGuarantor.get(g) ?? []), patByExt.get(p.ext)!]);
    }
    for (const [g, members] of byGuarantor) {
      for (let i = 0; i < members.length; i += 1000) await tx.update(s.patients).set({ guarantorId: g }).where(inArray(s.patients.id, members.slice(i, i + 1000)));
    }
    const guarantorOf = new Map<number, number>();
    for (const p of plan.patients) guarantorOf.set(patByExt.get(p.ext)!, patByExt.get(p.guarantorExt)!);
    const guarantorFor = async (patientId: number) => {
      if (guarantorOf.has(patientId)) return guarantorOf.get(patientId)!;
      const [r] = await tx.select({ g: s.patients.guarantorId }).from(s.patients).where(eq(s.patients.id, patientId));
      const g = r?.g ?? patientId;
      guarantorOf.set(patientId, g);
      return g;
    };
    const primaryProv = new Map<number, number | null>();
    plan.patients.forEach((p, i) => primaryProv.set(patIds[i], p.providerExt ? (provByExt.get(p.providerExt) ?? null) : null));
    const providerFor = (ext: string | null, patientId: number) => (ext ? provByExt.get(ext) : undefined) ?? primaryProv.get(patientId) ?? anyProvider ?? null;

    // ---- insurance: carriers, employer plans, coverage
    const carriers = await tx.select().from(s.carriers).where(eq(s.carriers.practiceId, practiceId));
    const plansHere = await tx.select().from(s.insurancePlans).where(eq(s.insurancePlans.practiceId, practiceId));
    const carrierKey = (name: string, payerId: string | null) => carriers.find((c) => (payerId && c.payerId === payerId) || c.name.toLowerCase() === name.toLowerCase());
    for (const c of plan.coverage) {
      let carrier = carrierKey(c.carrier, c.payerId);
      if (!carrier) {
        [carrier] = await tx.insert(s.carriers).values({ practiceId, name: c.carrier, payerId: c.payerId }).returning();
        carriers.push(carrier);
        link("carriers", carrier.id, c.carrier);
      }
      let ip = plansHere.find((x) => x.carrierId === carrier!.id && (x.groupNumber ?? "") === (c.groupNumber ?? "") && (x.employer ?? "").toLowerCase() === (c.employer ?? "").toLowerCase());
      if (!ip) {
        [ip] = await tx
          .insert(s.insurancePlans)
          .values({
            practiceId,
            carrierId: carrier.id,
            employer: c.employer,
            groupNumber: c.groupNumber,
            groupName: c.groupName,
            planName: c.groupName,
            annualMaxCents: c.annualMaxCents,
            deductibleCents: c.deductibleCents,
            feeScheduleId: null,
            coverage: c.coverage ?? { diagnostic: 100, preventive: 100, restorative: 80, endodontics: 80, periodontics: 80, oral_surgery: 80, prosthodontics: 50 },
          })
          .returning();
        plansHere.push(ip);
        link("insurance_plans", ip.id);
      }
      const [pi] = await tx
        .insert(s.patientInsurance)
        .values({ practiceId, patientId: patByExt.get(c.patientExt)!, planId: ip.id, ordinal: c.ordinal, subscriberPatientId: patByExt.get(c.subscriberExt)!, subscriberMemberId: c.memberId, relationship: c.relationship })
        .returning({ id: s.patientInsurance.id });
      link("patient_insurance", pi.id);
    }

    // ---- chart: treatment plans for planned work, then every procedure (no ledger postings)
    const planFor = new Map<number, number>();
    for (const pid of new Set(plan.procedures.filter((p) => p.status === "planned").map((p) => patByExt.get(p.patientExt)!))) {
      const [tp] = await tx.insert(s.treatmentPlans).values({ practiceId, patientId: pid, name: `Treatment plan (from ${source})` }).returning({ id: s.treatmentPlans.id });
      planFor.set(pid, tp.id);
      link("treatment_plans", tp.id);
    }
    const ceIds = await insertReturning(
      tx,
      s.chartEntries,
      plan.procedures.map((p) => {
        const pid = patByExt.get(p.patientExt)!;
        return {
          practiceId,
          patientId: pid,
          procedureCodeId: codeId.get(p.code)!,
          tooth: p.tooth,
          surfaces: p.surfaces,
          area: p.area,
          status: p.status,
          providerId: providerFor(p.providerExt, pid),
          treatmentPlanId: p.status === "planned" ? planFor.get(pid)! : null,
          feeCents: p.status === "existing" || p.status === "condition" ? 0 : p.feeCents,
          completedOn: p.status === "completed" ? p.date : null,
          note: p.note,
          createdAt: new Date(`${p.date}T12:00:00Z`),
        };
      }),
    );
    ceIds.forEach((idv) => link("chart_entries", idv));

    // ---- appointments (double-booked chairs are allowed: they existed in the old schedule)
    const apIds = await insertReturning(
      tx,
      s.appointments,
      plan.appointments.map((a) => {
        const pid = patByExt.get(a.patientExt)!;
        const prov = providerFor(a.providerExt, pid);
        if (!prov) throw new Error("Appointments need at least one provider: include the providers file");
        return { practiceId, patientId: pid, operatoryId: opByName.get(a.operatory.toLowerCase())!, providerId: prov, date: a.date, startMin: a.startMin, durationMin: a.durationMin, status: a.status, reason: a.reason };
      }),
    );
    apIds.forEach((idv) => link("appointments", idv));

    // ---- money
    let depositId: number | null = null;
    if (plan.ledgerMode === "history") {
      const payRecs = plan.ledger.filter((l) => l.kind === "payment" || l.kind === "insurance_payment");
      if (payRecs.length) {
        const [d] = await tx.insert(s.deposits).values({ practiceId, depositedOn: addDays(cutover, -1), totalCents: 0, itemCount: 0, note: `${source} history (conversion)`, createdBy: user.id }).returning({ id: s.deposits.id });
        depositId = d.id;
        link("deposits", d.id);
      }
      const payRows = await Promise.all(
        payRecs.map(async (l) => {
          const pid = patByExt.get(l.patientExt)!;
          return { practiceId, source: (l.kind === "insurance_payment" ? "insurance" : "patient") as "insurance" | "patient", guarantorId: await guarantorFor(pid), method: l.method ?? "other", reference: l.reference, amountCents: -l.amountCents, receivedOn: l.date, depositId, createdBy: user.id };
        }),
      );
      const payIds = await insertReturning(tx, s.payments, payRows);
      payIds.forEach((idv) => link("payments", idv));
      const payIdFor = new Map(payRecs.map((l, i) => [l, payIds[i]]));
      if (depositId) {
        await tx.update(s.deposits).set({ totalCents: payRows.reduce((a, p) => a + p.amountCents, 0), itemCount: payRows.length }).where(eq(s.deposits.id, depositId));
      }
      const ledgerRows = await Promise.all(
        plan.ledger.map(async (l) => {
          const pid = patByExt.get(l.patientExt)!;
          return {
            practiceId,
            patientId: pid,
            guarantorId: await guarantorFor(pid),
            kind: l.kind,
            amountCents: l.amountCents,
            postedOn: l.date,
            description: l.description,
            method: l.method,
            reference: l.reference,
            providerId: l.providerExt ? (provByExt.get(l.providerExt) ?? null) : null,
            paymentId: payIdFor.get(l) ?? null,
            createdBy: user.id,
          };
        }),
      );
      (await insertReturning(tx, s.ledgerEntries, ledgerRows)).forEach((idv) => link("ledger_entries", idv));
    } else if (plan.ledgerMode === "balance") {
      const buckets = [
        ["current", 15, "0–30 days"],
        ["d31", 45, "31–60 days"],
        ["d61", 75, "61–90 days"],
        ["d91", 120, "over 90 days"],
      ] as const;
      const rows: (typeof s.ledgerEntries.$inferInsert)[] = [];
      for (const b of plan.balances) {
        const g = patByExt.get(b.guarantorExt)!;
        const head = await guarantorFor(g);
        for (const [k, days, label] of buckets) {
          const amt = b[k];
          if (!amt) continue;
          rows.push({
            practiceId,
            patientId: head,
            guarantorId: head,
            kind: amt > 0 ? "charge" : "adjustment",
            amountCents: amt,
            postedOn: addDays(cutover, -days),
            description: amt > 0 ? `Balance forward from ${source} (${label})` : `Credit balance forward from ${source}`,
            createdBy: user.id,
          });
        }
      }
      (await insertReturning(tx, s.ledgerEntries, rows)).forEach((idv) => link("ledger_entries", idv));
    }

    // ---- recall: from visit history, then the old system's due dates (which hold until the next visit)
    const newPatientIds = [...patIds];
    await syncRecalls(tx, practiceId, newPatientIds, today);
    if (plan.recalls.length) {
      await ensureRecallDefaults(tx, practiceId);
      const types = await tx.select().from(s.recallTypes).where(eq(s.recallTypes.practiceId, practiceId));
      for (const r of plan.recalls) {
        let type = types.find((t) => t.name.toLowerCase() === r.typeName.toLowerCase());
        if (!type) {
          [type] = await tx
            .insert(s.recallTypes)
            .values({ practiceId, name: r.typeName.slice(0, 1).toUpperCase() + r.typeName.slice(1).toLowerCase(), intervalMonths: r.intervalMonths, codes: [], minutes: 30, autoAssign: false, sort: 50 })
            .returning();
          types.push(type);
          link("recall_types", type.id, r.typeName);
        }
        const pid = patByExt.get(r.patientExt)!;
        const [cur] = await tx.select().from(s.patientRecalls).where(and(eq(s.patientRecalls.patientId, pid), eq(s.patientRecalls.recallTypeId, type.id)));
        const values = { dueOverride: r.due, overrideSetOn: cutover, note: `Due date from ${source}` };
        if (cur) await tx.update(s.patientRecalls).set({ ...values, active: true, inactiveReason: null }).where(eq(s.patientRecalls.id, cur.id));
        else await tx.insert(s.patientRecalls).values({ practiceId, patientId: pid, recallTypeId: type.id, assignedOn: cutover, ...values });
      }
    }
    if (newPatientIds.length) {
      for (let i = 0; i < newPatientIds.length; i += 1000) {
        const rs = await tx.select({ id: s.patientRecalls.id }).from(s.patientRecalls).where(inArray(s.patientRecalls.patientId, newPatientIds.slice(i, i + 1000)));
        rs.forEach((r) => link("patient_recalls", r.id));
      }
    }

    // ---- notes: signed and locked, marked as imported
    const noteIds = await insertReturning(
      tx,
      s.clinicalNotes,
      plan.notes.map((n) => {
        const pid = patByExt.get(n.patientExt)!;
        return {
          practiceId,
          patientId: pid,
          noteDate: n.date,
          providerId: primaryProv.get(pid) ?? null,
          body: n.body,
          status: "signed" as const,
          authorId: user.id,
          signedAt: new Date(`${n.date}T12:00:00Z`),
          signedBy: user.id,
          signedName: `Imported from ${source}${n.author ? ` (author: ${n.author})` : ""}`,
          contentHash: createHash("sha256").update(n.body, "utf8").digest("hex"),
          createdAt: new Date(`${n.date}T12:00:00Z`),
        };
      }),
    );
    noteIds.forEach((idv) => link("clinical_notes", idv));

    // ---- lock the old history so nothing gets posted into it by mistake
    if (batch.options.closeBooks) {
      const through = addDays(cutover, -1);
      if (!practice.closedThrough || practice.closedThrough < through) await tx.update(s.practices).set({ closedThrough: through }).where(eq(s.practices.id, practiceId));
    }

    // ---- record what was created
    for (let i = 0; i < links.length; i += 500) {
      await tx.insert(s.importLinks).values(links.slice(i, i + 500).map((l) => ({ ...l, practiceId, batchId })));
    }
    const expectedBalances: Record<string, number> = {};
    for (const p of plan.patients) if (p.guarantorExt === p.ext && p.balanceCents != null) expectedBalances[String(patByExt.get(p.ext))] = p.balanceCents;
    const report = { ...summarize(plan), keptFees, expectedBalances, importedAt: new Date().toISOString() };
    await tx
      .update(s.importBatches)
      .set({ status: "imported", importedAt: new Date(), importedBy: user.id, prior, report })
      .where(eq(s.importBatches.id, batchId));
    await tx.insert(s.auditEvents).values({ practiceId, userId: user.id, actor: user.name, action: "import", entity: "import_batch", entityId: batchId, data: report.totals });
    return report;
  });
}

const chunks = <T,>(xs: T[], n = 1000) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/** What the practice has added to imported patients since; any of it blocks undo. */
export async function undoBlockers(db: AnyDb, practiceId: number, batchId: number) {
  const links = await db.select().from(s.importLinks).where(eq(s.importLinks.batchId, batchId));
  const ids = (entity: string) => links.filter((l) => l.entity === entity).map((l) => l.localId);
  const patients = ids("patients");
  const out: string[] = [];
  const later = await db
    .select({ id: s.importBatches.id })
    .from(s.importBatches)
    .where(and(eq(s.importBatches.practiceId, practiceId), eq(s.importBatches.status, "imported"), gt(s.importBatches.id, batchId)));
  if (later.length) out.push("a later import (undo that one first)");
  if (!patients.length) return out;
  const count = async (table: typeof s.ledgerEntries | typeof s.appointments | typeof s.chartEntries | typeof s.clinicalNotes | typeof s.perioExams | typeof s.communications | typeof s.claims, entity: string, label: string) => {
    let n = 0;
    const mine = ids(entity);
    for (const part of chunks(patients)) {
      const where = and(inArray(table.patientId, part), mine.length ? notInArray(table.id, mine) : undefined);
      const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(table).where(where);
      n += r.n;
    }
    if (n) out.push(`${n} ${label}`);
  };
  await count(s.ledgerEntries, "ledger_entries", "ledger entries");
  await count(s.appointments, "appointments", "appointments");
  await count(s.chartEntries, "chart_entries", "chart entries");
  await count(s.clinicalNotes, "clinical_notes", "clinical notes");
  await count(s.perioExams, "-", "perio exams");
  await count(s.communications, "-", "messages / contacts");
  await count(s.claims, "-", "claims");
  return out;
}

/** Remove everything a batch created, in reverse dependency order, and put practice settings back. */
export async function undoImport(db: AnyDb, practiceId: number, batchId: number, user: ImportUser) {
  const [batch] = await db.select().from(s.importBatches).where(and(eq(s.importBatches.practiceId, practiceId), eq(s.importBatches.id, batchId)));
  if (!batch) throw new Error("Import not found");
  if (batch.status !== "imported") throw new Error("Only a completed import can be undone");
  const blockers = await undoBlockers(db, practiceId, batchId);
  if (blockers.length) throw new Error(`Can't undo: the practice has already added ${blockers.join(", ")} for imported patients. Undo is only for a conversion nobody has started using.`);
  const links = await db.select().from(s.importLinks).where(eq(s.importLinks.batchId, batchId));
  const ids = (entity: string) => links.filter((l) => l.entity === entity).map((l) => l.localId);
  try {
    await db.transaction(async (tx) => {
      const del = async (table: Parameters<AnyDb["delete"]>[0], entity: string) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        for (const part of chunks(ids(entity))) await tx.delete(table).where(inArray((table as any).id, part));
      };
      await del(s.clinicalNotes, "clinical_notes");
      await del(s.patientRecalls, "patient_recalls");
      await del(s.appointments, "appointments");
      await del(s.ledgerEntries, "ledger_entries");
      await del(s.payments, "payments");
      await del(s.deposits, "deposits");
      await del(s.chartEntries, "chart_entries");
      await del(s.treatmentPlans, "treatment_plans");
      await del(s.patientInsurance, "patient_insurance");
      await del(s.insurancePlans, "insurance_plans");
      await del(s.carriers, "carriers");
      for (const part of chunks(ids("patients"))) await tx.update(s.patients).set({ guarantorId: null }).where(inArray(s.patients.id, part));
      // audit rows about these patients stay (they're the record that the import and undo happened)
      await del(s.patients, "patients");
      await del(s.recallTypes, "recall_types");
      await del(s.fees, "fees");
      await del(s.procedureCodes, "procedure_codes");
      if (batch.prior) await tx.update(s.practices).set({ closedThrough: batch.prior.closedThrough, defaultFeeScheduleId: batch.prior.defaultFeeScheduleId }).where(eq(s.practices.id, practiceId));
      await del(s.feeSchedules, "fee_schedules");
      await del(s.operatories, "operatories");
      await del(s.providers, "providers");
      await del(s.locations, "locations");
      await tx.delete(s.importLinks).where(eq(s.importLinks.batchId, batchId));
      await tx.update(s.importBatches).set({ status: "undone", undoneAt: new Date(), undoneBy: user.id }).where(eq(s.importBatches.id, batchId));
      await tx.insert(s.auditEvents).values({ practiceId, userId: user.id, actor: user.name, action: "undo_import", entity: "import_batch", entityId: batchId, data: { rows: links.length } });
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/foreign key/i.test(msg)) throw new Error("Can't undo: something added after the import uses imported codes, chairs, providers or insurance plans.");
    throw e;
  }
  return { removed: links.length };
}

/** After an import: counts and money, compared with what the old system said. */
export async function reconcileBatch(db: AnyDb, practiceId: number, batchId: number, today: string) {
  const [batch] = await db.select().from(s.importBatches).where(and(eq(s.importBatches.practiceId, practiceId), eq(s.importBatches.id, batchId)));
  if (!batch || batch.status !== "imported") return null;
  const links = await db.select().from(s.importLinks).where(eq(s.importLinks.batchId, batchId));
  const ids = (entity: string) => links.filter((l) => l.entity === entity).map((l) => l.localId);
  const patients = ids("patients");
  const pats = patients.length ? (await Promise.all(chunks(patients).map((part) => db.select().from(s.patients).where(inArray(s.patients.id, part))))).flat() : [];
  const guarantors = [...new Set(pats.map((p) => p.guarantorId ?? p.id))];
  const entries = guarantors.length
    ? (await Promise.all(chunks(guarantors).map((part) => db.select({ guarantorId: s.ledgerEntries.guarantorId, amountCents: s.ledgerEntries.amountCents, postedOn: s.ledgerEntries.postedOn }).from(s.ledgerEntries).where(inArray(s.ledgerEntries.guarantorId, part))))).flat()
    : [];
  const aging = { current: 0, d31_60: 0, d61_90: 0, over90: 0, credit: 0, balance: 0 };
  const balanceOf = new Map<number, number>();
  for (const g of guarantors) {
    const mine = entries.filter((e) => e.guarantorId === g);
    const a = ageAccount(mine, today);
    aging.current += a.current;
    aging.d31_60 += a.d31_60;
    aging.d61_90 += a.d61_90;
    aging.over90 += a.over90;
    aging.credit += a.credit;
    aging.balance += a.balance;
    balanceOf.set(g, a.balance);
  }
  const expected = ((batch.report as { expectedBalances?: Record<string, number> } | null)?.expectedBalances ?? {}) as Record<string, number>;
  const mismatches = Object.entries(expected)
    .map(([g, want]) => ({ guarantorId: Number(g), want, got: balanceOf.get(Number(g)) ?? 0 }))
    .filter((m) => m.want !== m.got)
    .map((m) => {
      const p = pats.find((x) => x.id === m.guarantorId);
      return { ...m, name: p ? `${p.firstName} ${p.lastName}` : `#${m.guarantorId}`, chartNo: p?.chartNo ?? "" };
    });
  const appts = ids("appointments");
  const apRows = appts.length ? (await Promise.all(chunks(appts).map((part) => db.select({ date: s.appointments.date, status: s.appointments.status }).from(s.appointments).where(inArray(s.appointments.id, part))))).flat() : [];
  const ce = ids("chart_entries");
  const ceRows = ce.length ? (await Promise.all(chunks(ce).map((part) => db.select({ status: s.chartEntries.status }).from(s.chartEntries).where(inArray(s.chartEntries.id, part))))).flat() : [];
  const byStatus = (st: string) => ceRows.filter((r) => r.status === st).length;
  return {
    patients: pats.length,
    activePatients: pats.filter((p) => p.status === "active").length,
    families: guarantors.length,
    providers: ids("providers").length,
    futureAppointments: apRows.filter((a) => a.date >= today && a.status !== "cancelled" && a.status !== "broken").length,
    pastAppointments: apRows.filter((a) => a.date < today).length,
    procedures: { completed: byStatus("completed"), planned: byStatus("planned"), existing: byStatus("existing"), condition: byStatus("condition") },
    coverage: ids("patient_insurance").length,
    recalls: ids("patient_recalls").length,
    notes: ids("clinical_notes").length,
    aging,
    mismatches,
    expectedCount: Object.keys(expected).length,
  };
}
