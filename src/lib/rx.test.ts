import { describe, expect, it } from "vitest";
import { checkRx, classesIn, deaValid, dispenseLabel, quantityInWords, rxTitle, type RxPatient, type RxPrescriber } from "./rx";

const TODAY = "2026-11-23";
const dds: RxPrescriber = { kind: "dentist", name: "Dr. Reyes", lastName: "Reyes", dea: "BR1234563" };
const plain: RxPatient = { allergies: null, medicalAlerts: null, age: 40 };
const levels = (xs: { level: string; text: string }[]) => xs.map((x) => `${x.level}: ${x.text}`);

describe("DEA number", () => {
  it("checks the digit and the last-name initial", () => {
    expect(deaValid("BR1234563")).toBe(true);
    expect(deaValid("br1234563", "Reyes")).toBe(true);
    expect(deaValid("BR1234564")).toBe(false); // check digit
    expect(deaValid("BR1234563", "Whitaker")).toBe(false); // initial
    expect(deaValid("B91234563", "Whitaker")).toBe(true); // 9 = business name
    expect(deaValid("QR1234563")).toBe(false); // not a registrant type
    expect(deaValid("BR12345")).toBe(false);
  });
});

describe("drug classes", () => {
  it("reads brands, generics and allergy notes", () => {
    expect([...classesIn("Augmentin")]).toEqual(["penicillin"]);
    expect(classesIn("PCN - hives").has("penicillin")).toBe(true);
    expect([...classesIn("Acetaminophen/Codeine")].sort()).toEqual(["acetaminophen", "codeine_tramadol", "opioid"]);
    expect(classesIn("Cefuroxime").has("cephalosporin")).toBe(true);
    expect(classesIn("Latex").size).toBe(0);
    expect(classesIn("cashew").has("nsaid")).toBe(false); // "asa" only as a word
  });
});

describe("prescription checks", () => {
  it("warns on allergies, including penicillin–cephalosporin cross-reactivity", () => {
    const pcn = { ...plain, allergies: "Penicillin" };
    expect(levels(checkRx({ drug: "Amoxicillin", quantity: 21, refills: 0, schedule: null }, pcn, dds, [], TODAY))).toEqual([expect.stringMatching(/^warn: Allergy/)]);
    expect(levels(checkRx({ drug: "Cephalexin", quantity: 28, refills: 0, schedule: null }, pcn, dds, [], TODAY))).toEqual([expect.stringMatching(/^warn: Penicillin allergy listed/)]);
    expect(checkRx({ drug: "Clindamycin", quantity: 21, refills: 0, schedule: null }, pcn, dds, [], TODAY)).toEqual([]);
  });

  it("blocks controlled substances without a good DEA number, and refills the law doesn't allow", () => {
    const hydro = { drug: "Hydrocodone/Acetaminophen", strength: "5 mg/325 mg", quantity: 10, refills: 0, schedule: "II" as const };
    expect(checkRx(hydro, plain, dds, [], TODAY)).toEqual([]);
    expect(checkRx(hydro, plain, { ...dds, dea: null }, [], TODAY)[0]).toMatchObject({ level: "block", text: expect.stringContaining("no DEA number") });
    expect(checkRx(hydro, plain, { ...dds, dea: "BR1234564" }, [], TODAY)[0].text).toContain("doesn't check out");
    expect(checkRx({ ...hydro, refills: 1 }, plain, dds, [], TODAY)[0].text).toBe("Schedule II prescriptions can't have refills");
    expect(checkRx({ ...hydro, schedule: "III", refills: 6 }, plain, dds, [], TODAY)[0].text).toContain("at most 5 refills");
    expect(checkRx(hydro, plain, { ...dds, kind: "hygienist", name: "Jordan Lee" }, [], TODAY)[0].text).toContain("isn't a dentist");
  });

  it("warns on blood thinners with NSAIDs, codeine in children and repeats", () => {
    const ibu = { drug: "Ibuprofen", strength: "600 mg", quantity: 20, refills: 0, schedule: null };
    expect(levels(checkRx(ibu, { ...plain, medicalAlerts: "Blood thinners (warfarin)" }, dds, [], TODAY))).toEqual([expect.stringContaining("bleeding risk")]);
    expect(levels(checkRx({ drug: "Acetaminophen/Codeine", quantity: 12, refills: 0, schedule: "III" }, { ...plain, age: 9 }, dds, [], TODAY))).toEqual([expect.stringContaining("contraindicated under 12")]);
    const recent = [{ drug: "Ibuprofen", writtenOn: "2026-11-16", voided: false }, { drug: "Ibuprofen", writtenOn: "2026-10-01", voided: false }];
    expect(levels(checkRx(ibu, plain, dds, recent, TODAY))).toEqual(["warn: Ibuprofen was already prescribed on 2026-11-16"]);
    expect(checkRx(ibu, plain, dds, [{ ...recent[0], voided: true }], TODAY)).toEqual([]);
  });
});

describe("printing", () => {
  it("writes controlled quantities in words", () => {
    expect(quantityInWords(12)).toBe("twelve");
    expect(quantityInWords(21)).toBe("twenty-one");
    expect(quantityInWords(140)).toBe("one hundred forty");
    expect(dispenseLabel({ quantity: 10, schedule: "II" })).toBe("#10 (ten)");
    expect(dispenseLabel({ quantity: 21, schedule: null })).toBe("#21");
    expect(rxTitle({ drug: "Amoxicillin", strength: "500 mg", form: "capsule" })).toBe("Amoxicillin 500 mg capsule");
  });
});
