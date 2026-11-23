"use client";

import { useState } from "react";
import { logCsvExport } from "@/app/report-actions";
import { csvFilename, toCsv } from "@/lib/report-builder";

export type CsvRow = (string | number | null | undefined)[];

/**
 * Download what a list or report shows as a CSV file. The rows are the ones
 * already on screen (plain values: dollars as 12.34, ISO dates); the export
 * is recorded in the audit log before the file is made.
 */
export function CsvButton({ name, today, header, rows, className }: { name: string; today: string; header: string[]; rows: CsvRow[] | (() => CsvRow[]); className?: string }) {
  const [busy, setBusy] = useState(false);
  async function download() {
    setBusy(true);
    try {
      const data = (typeof rows === "function" ? rows() : rows).map((r) => r.map((v) => (v == null ? "" : v)));
      await logCsvExport(name, data.length);
      const blob = new Blob([toCsv(header, data)], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = csvFilename(name, today);
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } finally {
      setBusy(false);
    }
  }
  return (
    <button type="button" className={className ?? "text-[12px] text-muted hover:text-ink hover:underline print:hidden"} disabled={busy} onClick={download}>
      {busy ? "Exporting…" : "Export CSV"}
    </button>
  );
}
