import { describe, expect, it } from "vitest";
import { alertsFrom, canonical, changedSince, chartChanges, DEFAULT_FORMS, prefill, validateAnswers } from "./forms";

const reg = DEFAULT_FORMS.find((f) => f.key === "registration")!.fields;
const med = DEFAULT_FORMS.find((f) => f.key === "medical")!.fields;
const TODAY = "2026-11-22";

describe("form answers", () => {
  it("requires what's required, checks formats, and drops what the form doesn't ask", () => {
    const { answers, errors } = validateAnswers(reg, { first: " Maya ", last: "", dob: "2030-01-01", phone: "555-0101", email: "nope", sex: "Robot", injected: "x", has_ins: "maybe" }, TODAY);
    expect(answers.first).toBe("Maya");
    expect(answers.injected).toBeUndefined();
    expect(errors).toMatchObject({ last: "Required", dob: "Enter a valid date", phone: "Enter a phone number with area code", email: "Enter a valid email", sex: "Choose one of the options", has_ins: "Answer yes or no" });
  });

  it("keeps details only for a yes, and only listed options for checkboxes", () => {
    const yes = Object.fromEntries(med.filter((f) => f.type === "yesno").map((f) => [f.id, "no"]));
    const { answers, errors } = validateAnswers(med, { ...yes, bleeding: "yes", bleeding__details: "warfarin", heart: "no", heart__details: "ignored", allergies: ["Latex", "Made up"] }, TODAY);
    expect(errors).toEqual({});
    expect(answers.bleeding__details).toBe("warfarin");
    expect(answers.heart__details).toBeUndefined();
    expect(answers.allergies).toEqual(["Latex"]);
  });
});

describe("what a form changes in the chart", () => {
  it("proposes only real differences in mapped fields", () => {
    const changes = chartChanges(reg, { first: "Maya", last: "Brooks", sex: "Female", textok: "yes", state: "md", phone: "(555) 020-7711" }, { firstName: "Maya", lastName: "Brook", sex: "U", textOk: false, state: "MD", phone: "(555) 020-7711" });
    expect(changes.map((c) => [c.field, c.from, c.to, c.value])).toEqual([
      ["lastName", "Brook", "Brooks", "Brooks"],
      ["sex", "Prefer not to say", "Female", "F"],
      ["textOk", "No", "Yes", true],
    ]);
  });

  it("turns condition answers into medical alerts and combines allergies", () => {
    const a = { bleeding: "yes", bleeding__details: "warfarin", joint: "yes", bp: "no", allergies: ["Penicillin or other antibiotics", "Latex"], allergies_other: "Shellfish" };
    expect(alertsFrom(med, a)).toEqual(["Joint replacement — check premedication", "Bleeding risk / blood thinners (warfarin)"]);
    const changes = chartChanges(med, a, { allergies: "Latex", medicalAlerts: "Hypertension" });
    expect(changes.find((c) => c.field === "allergies")?.to).toBe("Penicillin or other antibiotics, Latex, Shellfish");
    expect(changes.find((c) => c.field === "medicalAlerts")).toMatchObject({ from: "Hypertension", to: "Joint replacement — check premedication; Bleeding risk / blood thinners (warfarin)" });
    // "none" isn't an allergy, and an unchanged chart proposes nothing
    expect(chartChanges(med, { allergies_other: "none" }, { allergies: "", medicalAlerts: "" })).toEqual([]);
  });
});

describe("history and integrity", () => {
  it("shows which answers changed since last time", () => {
    expect([...changedSince(med, { bp: "no", meds: "Lisinopril" }, { bp: "yes", meds: "Lisinopril" })]).toEqual(["bp"]);
    expect(changedSince(med, null, { bp: "yes" }).size).toBe(0);
  });

  it("hashes the same content the same way regardless of key order", () => {
    expect(canonical({ b: 1, a: [{ y: 2, x: 1 }] })).toBe(canonical({ a: [{ x: 1, y: 2 }], b: 1 }));
    expect(canonical({ a: "1" })).not.toBe(canonical({ a: 1 }));
  });

  it("prefills from the chart and from last time's answers", () => {
    const p = prefill(reg, { firstName: "Rob", sex: "M", textOk: true, email: null }, { referral: "Friend or family" });
    expect(p).toMatchObject({ first: "Rob", sex: "Male", textok: "yes", referral: "Friend or family" });
    expect(p.email).toBeUndefined();
  });
});
