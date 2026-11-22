import { describe, expect, it } from "vitest";
import { fillTemplate, missingPrompts, parseTemplate } from "./note-template";
import { compare, emptyChart, entryPath, sanitizeChart, screenSites, summarize } from "./perio";

describe("perio chart geometry", () => {
  it("puts distal on the outside of each arch", () => {
    expect(screenSites("3", "f")).toEqual([0, 1, 2]); // UR: distal left
    expect(screenSites("14", "f")).toEqual([2, 1, 0]); // UL: mesial left
    expect(screenSites("19", "l")).toEqual([5, 4, 3]); // LL: mesial left
    expect(screenSites("30", "l")).toEqual([3, 4, 5]); // LR: distal left
  });

  it("follows the standard probing path and skips missing teeth", () => {
    const chart = emptyChart(["1", "16", "17", "32"]);
    const path = entryPath(chart);
    expect(path).toHaveLength(28 * 6);
    expect(path.slice(0, 3)).toEqual([{ tooth: "2", site: 0 }, { tooth: "2", site: 1 }, { tooth: "2", site: 2 }]); // 2 facial D->M
    const upperLingualStart = 14 * 3;
    expect(path[upperLingualStart]).toEqual({ tooth: "15", site: 3 }); // 15 lingual, distal first going right-to-left
    const lowerLingualStart = 28 * 3;
    expect(path[lowerLingualStart]).toEqual({ tooth: "18", site: 3 }); // 18 lingual distal first
    expect(path.at(-1)).toEqual({ tooth: "18", site: 0 }); // ends at 18 facial distal
  });
});

describe("perio summary and comparison", () => {
  const chart = emptyChart(["1"]);
  chart["3"].pd = [5, 3, 6, 4, 2, 3];
  chart["3"].rec = [1, 0, 2, null, null, null];
  chart["3"].bop = [true, false, true, false, false, false];
  chart["3"].mobility = 1;
  chart["3"].furcation = { f: 2 };

  it("counts pockets, bleeding and attachment loss", () => {
    const s = summarize(chart);
    expect(s.teethPresent).toBe(31);
    expect(s.sitesProbed).toBe(6);
    expect(s.meanPd).toBe(3.8);
    expect(s.sites4to5).toBe(2);
    expect(s.sites6plus).toBe(1);
    expect(s.maxCal).toBe(8);
    expect(s.bopPercent).toBe(1.1); // 2 of 186 sites
    expect(s.mobileTeeth).toBe(1);
    expect(s.furcations).toBe(1);
  });

  it("flags sites that changed by 2 mm or more", () => {
    const later = structuredClone(chart);
    later["3"].pd = [7, 3, 4, 4, 2, null];
    const c = compare(chart, later);
    expect(c.delta["3"]).toEqual([2, 0, -2, 0, 0, null]);
    expect(c.worse).toBe(1);
    expect(c.better).toBe(1);
  });

  it("rejects impossible measurements", () => {
    expect(() => sanitizeChart({ "3": { pd: [20] } })).toThrow(/probing depth/);
    expect(() => sanitizeChart({ "3": { rec: [-9] } })).toThrow(/recession/);
    const ok = sanitizeChart({ "3": { pd: ["4", 3], bop: [1, 0], furcation: { f: 0, l: 2 } } });
    expect(ok["3"].pd.slice(0, 3)).toEqual([4, 3, null]);
    expect(ok["3"].bop.slice(0, 2)).toEqual([true, false]);
    expect(ok["3"].furcation).toEqual({ l: 2 });
    expect(Object.keys(ok)).toHaveLength(32);
  });
});

describe("note templates", () => {
  const body = "Anesthetic: {{Anesthetic: Lidocaine 2% | Articaine 4% | None}}, {{Carpules}} carpules.\nDone: {{procedures}}.";
  const seg = parseTemplate(body);

  it("finds choices, free-text prompts and the procedures token", () => {
    expect(seg.map((s) => s.kind)).toEqual(["text", "choice", "text", "input", "text", "procedures", "text"]);
    expect(seg[1]).toMatchObject({ label: "Anesthetic", options: ["Lidocaine 2%", "Articaine 4%", "None"] });
  });

  it("fills the template and reports unanswered prompts", () => {
    const values = { [seg[1].kind === "choice" ? seg[1].key : ""]: "Articaine 4%" };
    expect(missingPrompts(seg, values)).toEqual(["Carpules"]);
    expect(fillTemplate(seg, values, ["D2392 Resin, 2 surfaces #30 MO"])).toBe(
      "Anesthetic: Articaine 4%, [Carpules: not recorded] carpules.\nDone: D2392 Resin, 2 surfaces #30 MO.",
    );
  });

  it("treats a colon without options as a free-text label", () => {
    expect(parseTemplate("BP {{BP: systolic/diastolic}}")[1]).toMatchObject({ kind: "input", label: "BP: systolic/diastolic" });
  });
});
