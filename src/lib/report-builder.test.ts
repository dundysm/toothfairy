import { describe, expect, it } from "vitest";
import { checkSpec, csvFilename, csvValue, describeFilter, isSummary, resolvePreset, starters, toCsv } from "./report-builder";

const TODAY = "2026-11-23"; // a Monday

describe("report builder specs", () => {
  it("accepts every ready-made report", () => {
    for (const s of starters(TODAY)) expect(checkSpec(s.spec), s.key).toMatchObject({ ok: true });
  });

  it("rejects unknown fields, summaries and operators that don't fit, and values that don't parse", () => {
    const base = { source: "patients", columns: [{ field: "name" }] };
    expect(checkSpec({ ...base, source: "users" }).ok).toBe(false);
    expect(checkSpec({ ...base, columns: [{ field: "password_hash" }] })).toMatchObject({ ok: false });
    expect(checkSpec({ ...base, columns: [{ field: "name", agg: "sum" }] })).toMatchObject({ ok: false });
    expect(checkSpec({ ...base, filters: [{ field: "name", op: "gt", value: "5" }] })).toMatchObject({ ok: false });
    expect(checkSpec({ ...base, filters: [{ field: "birth_date", op: "eq", value: "yesterday" }] })).toMatchObject({ ok: false });
    expect(checkSpec({ ...base, filters: [{ field: "status", op: "in", value: ["active", "nope"] }] })).toMatchObject({ ok: false });
    expect(checkSpec({ ...base, filters: [{ field: "family_balance", op: "between", value: "10", value2: "" }] })).toMatchObject({ ok: false });
    expect(checkSpec({ ...base, sort: [{ field: "phone", dir: "asc" }] })).toMatchObject({ ok: false });
    expect(checkSpec({ ...base, filters: [{ field: "family_balance", op: "gt", value: "$1,250.50" }, { field: "phone", op: "empty" }] })).toMatchObject({ ok: true });
  });

  it("is a summary as soon as a column is summarized or rows are counted", () => {
    expect(isSummary({ columns: [{ field: "name" }] })).toBe(false);
    expect(isSummary({ columns: [{ field: "carrier" }, { field: "_rows" }] })).toBe(true);
    expect(isSummary({ columns: [{ field: "carrier" }, { field: "family_balance", agg: "sum" }] })).toBe(true);
  });

  it("works out relative periods (weeks start Monday)", () => {
    expect(resolvePreset("this_week", TODAY)).toEqual(["2026-11-23", "2026-11-29"]);
    expect(resolvePreset("last_week", "2026-11-29")).toEqual(["2026-11-16", "2026-11-22"]);
    expect(resolvePreset("last_month", TODAY)).toEqual(["2026-10-01", "2026-10-31"]);
    expect(resolvePreset("this_month", "2026-02-10")).toEqual(["2026-02-01", "2026-02-28"]);
    expect(resolvePreset("this_quarter", TODAY)).toEqual(["2026-10-01", "2026-12-31"]);
    expect(resolvePreset("last_quarter", "2026-02-01")).toEqual(["2025-10-01", "2025-12-31"]);
    expect(resolvePreset("last_year", TODAY)).toEqual(["2025-01-01", "2025-12-31"]);
    expect(resolvePreset("next_month", "2026-12-05")).toEqual(["2027-01-01", "2027-01-31"]);
  });

  it("describes filters in words", () => {
    expect(describeFilter("patients", { field: "status", op: "in", value: ["active", "inactive"] }, TODAY)).toBe("Status is Active or Inactive");
    expect(describeFilter("procedures", { field: "completed_on", op: "range", value: "last_month" }, TODAY)).toBe("Completed on last month (Oct 1, 2026 – Oct 31, 2026)");
    expect(describeFilter("patients", { field: "family_balance", op: "gt", value: "100" }, TODAY)).toBe("Family balance (guarantor) more than $100.00");
  });
});

describe("CSV", () => {
  it("quotes, escapes, adds a BOM and defuses spreadsheet formulas", () => {
    const csv = toCsv(["Name", "Note", "Amount"], [
      ["Lopez, Ann", 'said "hi"', "-12.50"],
      ["=HYPERLINK(\"http://x\")", "+1 555", 3],
      ["@SUM(A1)", "line\nbreak", -4],
    ]);
    expect(csv.startsWith("﻿")).toBe(true);
    expect(csv.slice(1).split("\r\n")).toEqual([
      "Name,Note,Amount",
      '"Lopez, Ann","said ""hi""",-12.50',
      `"'=HYPERLINK(""http://x"")",'+1 555,3`,
      `'@SUM(A1),"line\nbreak",-4`,
      "",
    ]);
  });

  it("writes plain values: dollars, ISO dates, 24-hour times, labels", () => {
    expect(csvValue("money", 123456)).toBe("1234.56");
    expect(csvValue("time", 545)).toBe("09:05");
    expect(csvValue("bool", false)).toBe("No");
    expect(csvValue("enum", "broken", [{ value: "broken", label: "Broken (no-show)" }])).toBe("Broken (no-show)");
    expect(csvValue("date", null)).toBe("");
    expect(csvFilename('Claims: "open" / late', TODAY)).toBe("Claims open late 2026-11-23.csv");
    expect(csvFilename("Collections 2026-10-25 to 2026-11-23", TODAY)).toBe("Collections 2026-10-25 to 2026-11-23.csv");
  });
});
