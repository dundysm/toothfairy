import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { describe, expect, it } from "vitest";
import * as schema from "./schema";
import { activeTemplates, applySubmission, createPacket, packetByToken, sha, submitForm, verifyBirthDate } from "./forms";
import { canonical } from "../lib/forms";

const s = schema;
const SIG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

async function setup() {
  const db = drizzle(new PGlite(), { schema });
  await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  const [practice] = await db.insert(s.practices).values({ name: "Smile Dental" }).returning();
  const [patient] = await db.insert(s.patients).values({ practiceId: practice.id, chartNo: "1", firstName: "Maya", lastName: "Brook", birthDate: "1990-04-02", phone: "555-020-7711", allergies: "Latex" }).returning();
  const [user] = await db.insert(s.users).values({ practiceId: practice.id, email: "o@x.test", name: "Owner", role: "owner", passwordHash: "x" }).returning();
  return { db, practice, patient, user };
}

const allNo = (fields: { id: string; type: string }[]) => Object.fromEntries(fields.filter((f) => f.type === "yesno").map((f) => [f.id, "no"]));

describe("patient forms", () => {
  it("guards the link with the birth date, saves each form with a fingerprint, and completes the packet", async () => {
    const { db, practice, patient, user } = await setup();
    const templates = await activeTemplates(db, practice.id);
    expect(templates.map((t) => t.key)).toEqual(["registration", "medical", "dental", "hipaa", "consent"]);
    const { token } = await createPacket(db, practice.id, { patientId: patient.id, via: "link", createdBy: user.id });

    await expect(verifyBirthDate(db, token, "1990-04-03")).rejects.toThrow(/4 tries left/);
    const { secret } = await verifyBirthDate(db, token, "1990-04-02");
    const byKey = (k: string) => templates.find((t) => t.key === k)!;

    // without the birth-date session, nothing is saved
    await expect(submitForm(db, token, "wrong", { templateId: byKey("dental").id, answers: { reason: "Checkup" }, signature: null, signedName: null }, {})).rejects.toThrow(/date of birth/);
    // missing required answers are named
    await expect(submitForm(db, token, secret, { templateId: byKey("registration").id, answers: { first: "Maya" }, signature: null, signedName: null }, {})).rejects.toThrow(/Last name: Required/);

    const reg = await submitForm(db, token, secret, { templateId: byKey("registration").id, answers: { first: "Maya", last: "Brooks", dob: "1990-04-02", phone: "555-020-7711", textok: "yes", has_ins: "no", sex: "Female" }, signature: null, signedName: null }, { ip: "10.0.0.1" });
    expect(reg.packetComplete).toBe(false);
    const med = byKey("medical");
    await expect(submitForm(db, token, secret, { templateId: med.id, answers: allNo(med.fields), signature: null, signedName: "Maya Brooks" }, {})).rejects.toThrow(/sign in the box/);
    const medAnswers = { ...allNo(med.fields), bleeding: "yes", bleeding__details: "warfarin", allergies: ["Latex", "Penicillin or other antibiotics"] };
    const m = await submitForm(db, token, secret, { templateId: med.id, answers: medAnswers, signature: SIG, signedName: "Maya Brooks" }, {});
    await expect(submitForm(db, token, secret, { templateId: med.id, answers: medAnswers, signature: SIG, signedName: "Maya Brooks" }, {})).rejects.toThrow(/already sent/);
    await submitForm(db, token, secret, { templateId: byKey("dental").id, answers: { reason: "Cleaning" }, signature: null, signedName: null }, {});
    await submitForm(db, token, secret, { templateId: byKey("hipaa").id, answers: {}, signature: SIG, signedName: "Maya Brooks" }, {});
    const last = await submitForm(db, token, secret, { templateId: byKey("consent").id, answers: {}, signature: SIG, signedName: "Maya Brooks" }, {});
    expect(last.packetComplete).toBe(true);
    expect((await packetByToken(db, token))!.packet.status).toBe("completed");

    // the fingerprint covers exactly what was asked, answered and signed
    const [sub] = await db.select().from(s.formSubmissions).where(eq(s.formSubmissions.id, m.submissionId));
    expect(sub.contentHash).toBe(sha(canonical({ template: { key: "medical", version: 1, fields: sub.fields }, answers: sub.answers, signature: SIG, signedName: "Maya Brooks", signedAt: sub.signedAt!.toISOString() })));

    // staff apply chosen changes: last name, text consent, allergies, alerts; not the sex change
    await applySubmission(db, practice.id, reg.submissionId, ["lastName", "textOk"], user);
    await applySubmission(db, practice.id, m.submissionId, ["allergies", "medicalAlerts"], user);
    const [p] = await db.select().from(s.patients).where(eq(s.patients.id, patient.id));
    expect([p.lastName, p.textOk, p.sex, p.allergies, p.medicalAlerts]).toEqual(["Brooks", true, "U", "Latex, Penicillin or other antibiotics", "Bleeding risk / blood thinners (warfarin)"]);
    const [reviewed] = await db.select().from(s.formSubmissions).where(eq(s.formSubmissions.id, m.submissionId));
    expect(reviewed.reviewedAt).not.toBeNull();

    // editing the form later doesn't touch what was signed
    await db.update(s.formTemplates).set({ fields: [{ id: "x", type: "text", label: "New question" }], version: 2 }).where(eq(s.formTemplates.id, med.id));
    const [still] = await db.select().from(s.formSubmissions).where(eq(s.formSubmissions.id, m.submissionId));
    expect(still.fields.length).toBe(med.fields.length);
  });

  it("locks the link after five wrong birth dates", async () => {
    const { db, practice, patient } = await setup();
    const { token } = await createPacket(db, practice.id, { patientId: patient.id, via: "sms", createdBy: null });
    for (let i = 0; i < 4; i++) await expect(verifyBirthDate(db, token, "2000-01-01")).rejects.toThrow(/(try|tries) left/);
    await expect(verifyBirthDate(db, token, "2000-01-01")).rejects.toThrow(/Too many tries/);
    await expect(verifyBirthDate(db, token, "1990-04-02")).rejects.toThrow(/Too many tries/);
    expect(await packetByToken(db, "not-a-real-token-xxxxxx")).toBe(null);
  });
});
