import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import { reconcileBatch, runImport, undoImport, planBatch } from "../../db/importer";
import { decodeText, parseCsv, readTable } from "../csv";
import { autoMap, ENTITIES, ENTITY_KEYS, missingRequired, type EntityKey } from "./fields";
import { parseApptStatus, parseDate, parseLedger, parseMoney, parseProcStatus, parseTime, parseTooth, standardRecallType } from "./normalize";
import { buildPlan, type ParsedFile } from "./plan";

const SAMPLE = path.join(process.cwd(), "docs", "sample-dentrix-export");
const TODAY = "2026-11-22";

function sampleFiles(): Partial<Record<EntityKey, ParsedFile & { text: string; filename: string }>> {
  const out: Partial<Record<EntityKey, ParsedFile & { text: string; filename: string }>> = {};
  for (const e of ENTITY_KEYS) {
    const file = path.join(SAMPLE, `${e}.csv`);
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, "utf8");
    const t = readTable(text);
    out[e] = { ...t, mapping: autoMap(e, t.headers), text, filename: `${e}.csv` };
  }
  return out;
}

describe("csv", () => {
  it("handles quotes, embedded commas, quotes and line breaks, CRLF and a BOM", () => {
    const text = '﻿Name,Note\r\n"Hale, Robert","He said ""hi""\r\nthen left"\r\nLiu,plain\r\n\r\n';
    expect(parseCsv(text)).toEqual([
      ["Name", "Note"],
      ["Hale, Robert", 'He said "hi"\r\nthen left'],
      ["Liu", "plain"],
    ]);
  });
  it("sniffs tabs and pipes, pads short rows", () => {
    expect(readTable("a\tb\tc\n1\t2")).toEqual({ headers: ["a", "b", "c"], rows: [["1", "2", ""]] });
    expect(readTable("a|b\n1|2").rows).toEqual([["1", "2"]]);
  });
  it("decodes UTF-16 and Windows-1252 exports", () => {
    const u16 = new Uint8Array([0xff, 0xfe, 0x41, 0x00, 0x42, 0x00]);
    expect(decodeText(u16)).toBe("AB");
    const cp1252 = new Uint8Array([0x4a, 0x6f, 0x73, 0xe9]); // "José" in Windows-1252
    expect(decodeText(cp1252)).toBe("José");
  });
});

describe("normalizers", () => {
  it("reads export date formats and treats placeholders as blank", () => {
    expect(parseDate("03/05/2024", TODAY)).toBe("2024-03-05");
    expect(parseDate("3/5/24", TODAY)).toBe("2024-03-05");
    expect(parseDate("3/5/45", TODAY)).toBe("1945-03-05");
    expect(parseDate("2024-03-05 00:00:00", TODAY)).toBe("2024-03-05");
    expect(parseDate("20240305", TODAY)).toBe("2024-03-05");
    expect(parseDate("01/01/1900", TODAY)).toBe(null);
    expect(parseDate("02/30/2024", TODAY)).toBe("invalid");
    expect(parseDate("", TODAY)).toBe(null);
  });
  it("reads money with symbols, commas and accounting negatives", () => {
    expect(parseMoney("$1,234.56")).toBe(123456);
    expect(parseMoney("(12.00)")).toBe(-1200);
    expect(parseMoney("12.00-")).toBe(-1200);
    expect(parseMoney("-$45.00")).toBe(-4500);
    expect(parseMoney("9.38")).toBe(938);
    expect(parseMoney("abc")).toBe("invalid");
  });
  it("reads times", () => {
    expect(parseTime("9:30 AM")).toBe(570);
    expect(parseTime("1:00 PM")).toBe(780);
    expect(parseTime("12:15 AM")).toBe(15);
    expect(parseTime("0930")).toBe(570);
    expect(parseTime("13:30:00")).toBe(810);
    expect(parseTime("9am")).toBe(540);
    expect(parseTime("2024-03-05 14:00")).toBe(840);
    expect(parseTime("25:00")).toBe("invalid");
  });
  it("maps Dentrix-style statuses and teeth", () => {
    expect(parseProcStatus("C")).toEqual({ status: "completed" });
    expect(parseProcStatus("TP")).toEqual({ status: "planned" });
    expect(parseProcStatus("EO")).toEqual({ status: "existing" });
    expect(parseProcStatus("R")).toEqual({ status: "existing", referred: true });
    expect(parseProcStatus("D")).toBe("skip");
    expect(parseProcStatus("??")).toBe(null);
    expect(parseTooth("#03")).toBe("3");
    expect(parseTooth("a")).toBe("A");
    expect(parseTooth("51")).toBe("invalid");
    expect(parseApptStatus("", "2026-01-01", TODAY)).toBe("complete");
    expect(parseApptStatus("", "2027-01-01", TODAY)).toBe("scheduled");
    expect(parseApptStatus("No Show", "2026-01-01", TODAY)).toBe("broken");
    expect(standardRecallType("PROPHY")).toBe("Cleaning & exam");
    expect(standardRecallType("PERIO")).toBe("Perio maintenance");
    expect(standardRecallType("BWX")).toBe("Bitewing x-rays");
    expect(standardRecallType("FLUORIDE")).toBe(null);
  });
  it("signs ledger amounts by transaction type", () => {
    expect(parseLedger("Procedure", 6500)).toEqual({ kind: "charge", amountCents: 6500 });
    expect(parseLedger("Payment", 5000)).toEqual({ kind: "payment", amountCents: -5000 });
    expect(parseLedger("Insurance Payment", 20000)).toEqual({ kind: "insurance_payment", amountCents: -20000 });
    expect(parseLedger("Credit Adjustment", 2000)).toEqual({ kind: "adjustment", amountCents: -2000 });
    expect(parseLedger("Finance Charge", 938)).toEqual({ kind: "adjustment", amountCents: 938 });
    expect(parseLedger("Payment", -5000)).toEqual({ kind: "refund", amountCents: 5000 }); // bounced check
    expect(parseLedger("Mystery", 100)).toBe(null);
  });
});

describe("planner on the sample export", () => {
  it("auto-matches every required column", () => {
    for (const [e, f] of Object.entries(sampleFiles())) expect(missingRequired(e as EntityKey, f!.mapping), e).toEqual([]);
    expect(Object.keys(sampleFiles()).sort()).toEqual(["appointments", "fees", "insurance", "ledger", "notes", "patients", "procedures", "providers", "recall"]);
    expect(ENTITIES.balances.fields.some((f) => f.required)).toBe(true);
  });

  it("plans the conversion with warnings but no errors", () => {
    const plan = buildPlan(sampleFiles(), { providerAbbrs: [], codes: [], chartNos: [], importedPatients: [], importedProviders: [] }, TODAY);
    expect(plan.errors).toEqual([]);
    expect(plan.patients).toHaveLength(11);
    expect(new Set(plan.patients.map((p) => p.guarantorExt)).size).toBe(6);
    expect(plan.patients.find((p) => p.ext === "90011")!.guarantorExt).toBe("90010");
    expect(plan.ledgerMode).toBe("history");
    expect(plan.procedures).toHaveLength(24); // one deleted row skipped
    const warn = plan.warnings.map((w) => w.message).join("\n");
    expect(warn).toMatch(/Tooth "51"/);
    expect(warn).toMatch(/deleted/);
    expect(warn).toMatch(/No length/);
    expect(warn).toMatch(/"FLUORIDE" isn't a standard recall/);
    expect(warn).toMatch(/Email doesn't look valid/);
    const ar = plan.ledger.reduce((a, l) => a + l.amountCents, 0);
    expect(ar).toBe(24500 + 15500 + 33438 - 4500 + 0);
  });

  it("reports what blocks an import", () => {
    const files = sampleFiles();
    const bad = { ...files, balances: { headers: ["Account", "Current"], rows: [["90001", "10"]], mapping: autoMap("balances", ["Account", "Current"]) } };
    const plan = buildPlan(bad, { providerAbbrs: [], codes: [], chartNos: ["DX5001"], importedPatients: [], importedProviders: [] }, TODAY);
    const errs = plan.errors.map((e) => e.message).join("\n");
    expect(errs).toMatch(/either ledger history or balances/);
    expect(errs).toMatch(/Chart number is already used by a patient here/);
    const noPatients = buildPlan({ appointments: files.appointments }, { providerAbbrs: [], codes: [], chartNos: [], importedPatients: [], importedProviders: [] }, TODAY);
    expect(noPatients.errors.map((e) => e.message).join("\n")).toMatch(/Upload the patients file/);
  });
});

describe("import into a brand-new practice", () => {
  it("imports, reconciles to the penny, undoes cleanly and can run again", async () => {
    const db = drizzle(new PGlite(), { schema });
    await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
    const [practice] = await db.insert(schema.practices).values({ name: "New Practice" }).returning();
    const [owner] = await db.insert(schema.users).values({ practiceId: practice.id, email: "owner@new.test", name: "Owner", role: "owner", passwordHash: "x" }).returning();
    const user = { id: owner.id, name: owner.name };

    const makeBatch = async () => {
      const [b] = await db.insert(schema.importBatches).values({ practiceId: practice.id, options: { ledgerMode: "history", cutoverDate: TODAY, closeBooks: true }, createdBy: owner.id }).returning();
      for (const [entity, f] of Object.entries(sampleFiles())) {
        await db.insert(schema.importFiles).values({ practiceId: practice.id, batchId: b.id, entity, filename: f!.filename, content: f!.text, rowCount: f!.rows.length, headers: f!.headers, mapping: f!.mapping });
      }
      return b.id;
    };
    const count = async (table: string) => ((await db.execute(sql.raw(`select count(*)::int n from ${table}`))).rows[0] as { n: number }).n;

    const batchId = await makeBatch();
    expect((await planBatch(db, practice.id, batchId, TODAY)).errors).toEqual([]);
    const report = await runImport(db, practice.id, batchId, user, TODAY);
    expect(report.totals.patients).toBe(11);

    // a fresh practice got the setup it needs
    expect(await count("providers")).toBe(3);
    expect(await count("operatories")).toBe(4); // Hyg 1, Hyg 2, Op 3, Op 1
    expect(await count("locations")).toBe(1);
    const [p] = await db.select().from(schema.practices).where(eq(schema.practices.id, practice.id));
    expect(p.defaultFeeScheduleId).not.toBeNull();
    expect(p.closedThrough).toBe("2026-11-21");

    // money: every payment has allocations that add up, all in the conversion deposit
    const orphan = (await db.execute(sql`select count(*)::int n from ledger_entries where kind in ('payment','insurance_payment') and payment_id is null`)).rows[0] as { n: number };
    expect(orphan.n).toBe(0);
    const mism = (await db.execute(sql`select count(*)::int n from payments p where p.amount_cents <> -(select coalesce(sum(amount_cents),0) from ledger_entries l where l.payment_id = p.id)`)).rows[0] as { n: number };
    expect(mism.n).toBe(0);
    const undeposited = (await db.execute(sql`select count(*)::int n from payments where deposit_id is null`)).rows[0] as { n: number };
    expect(undeposited.n).toBe(0);

    // reconciliation: every family matches the old system except the one with no ledger behind its balance
    const rec = (await reconcileBatch(db, practice.id, batchId, TODAY))!;
    expect(rec.patients).toBe(11);
    expect(rec.families).toBe(6);
    expect(rec.aging.balance).toBe(24500 + 15500 + 33438 - 4500);
    expect(rec.mismatches).toEqual([expect.objectContaining({ name: "Yusuf Demir", want: 3500, got: 0 })]);
    expect(rec.procedures).toEqual({ completed: 17, planned: 6, existing: 1, condition: 0 });
    expect(rec.futureAppointments).toBe(6);

    // families, insurance, recall, notes came across
    const [paul] = await db.select().from(schema.patients).where(eq(schema.patients.chartNo, "DX5031"));
    const [sandy] = await db.select().from(schema.patients).where(eq(schema.patients.chartNo, "DX5030"));
    expect(paul.guarantorId).toBe(sandy.id);
    const cov = await db.select().from(schema.patientInsurance).where(eq(schema.patientInsurance.patientId, paul.id));
    expect(cov.map((c) => [c.ordinal, c.relationship]).sort()).toEqual([[1, "spouse"], [2, "self"]]);
    const perio = (await db.execute(sql`select pr.due_override::text due from patient_recalls pr join recall_types rt on rt.id = pr.recall_type_id where pr.patient_id = ${sandy.id} and rt.name = 'Perio maintenance'`)).rows[0] as { due: string };
    expect(perio.due).toBe("2026-04-20");
    const fluoride = await db.select().from(schema.recallTypes).where(and(eq(schema.recallTypes.practiceId, practice.id), eq(schema.recallTypes.name, "Fluoride")));
    expect(fluoride).toHaveLength(1);
    const badHash = (await db.execute(sql`select count(*)::int n from clinical_notes where content_hash <> encode(sha256(convert_to(body,'UTF8')),'hex') or status <> 'signed'`)).rows[0] as { n: number };
    expect(badHash.n).toBe(0);

    // undo: everything the import made is gone and settings are back
    await undoImport(db, practice.id, batchId, user);
    for (const t of ["patients", "providers", "appointments", "ledger_entries", "payments", "deposits", "chart_entries", "clinical_notes", "patient_recalls", "operatories", "locations", "procedure_codes", "carriers", "import_links"]) {
      expect(await count(t), t).toBe(0);
    }
    const [after] = await db.select().from(schema.practices).where(eq(schema.practices.id, practice.id));
    expect(after.closedThrough).toBeNull();
    expect(after.defaultFeeScheduleId).toBeNull();

    // and a second run works from scratch
    const again = await makeBatch();
    await runImport(db, practice.id, again, user, TODAY);
    expect(await count("patients")).toBe(11);

    // once staff start using the imported records, undo is refused
    const [rob] = await db.select().from(schema.patients).where(eq(schema.patients.chartNo, "DX5001"));
    const [op] = await db.select().from(schema.operatories).limit(1);
    await db.insert(schema.appointments).values({ practiceId: practice.id, patientId: rob.id, operatoryId: op.id, providerId: rob.primaryProviderId!, date: "2026-12-20", startMin: 600, durationMin: 30 });
    await expect(undoImport(db, practice.id, again, user)).rejects.toThrow(/already added 1 appointments/);
  }, 120_000);
});
