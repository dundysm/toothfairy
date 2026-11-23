import { and, eq } from "drizzle-orm";
import { schema as s } from "@/db";
import { runReport } from "@/db/report-builder";
import { checkSpec, csvFilename, csvValue, describeFilter, SOURCES, starters, toCsv } from "@/lib/report-builder";
import { audit, getContext } from "@/lib/session";

/*
 * Download a custom report as CSV. GET ?id=<saved report> or ?starter=<key>;
 * POST a form with `spec` (JSON) and `name` for a report being edited (the
 * filters can hold names, so they travel in the body, not the URL).
 * Every export is audited with what was exported.
 */

const MAX_ROWS = 50_000;

async function exportCsv(input: unknown, name: string) {
  let ctx;
  try {
    ctx = await getContext();
  } catch {
    return new Response("Sign in again", { status: 401 });
  }
  if (!ctx.can("reports.view")) return new Response("Not allowed", { status: 403 });
  const c = checkSpec(input);
  if (!c.ok) return new Response(c.error, { status: 400 });
  const spec = c.spec;
  if (!ctx.can(SOURCES[spec.source].permission)) return new Response("Not allowed", { status: 403 });
  const r = await runReport(ctx.db, { P: ctx.practiceId, today: ctx.today, tz: ctx.practice.timezone }, spec, MAX_ROWS);
  const body = toCsv(
    r.columns.map((col) => col.label),
    r.rows.map((row) => row.map((v, i) => csvValue(r.columns[i].type, v, r.columns[i].options))),
  );
  await audit(ctx, "export", "report", null, {
    name,
    source: spec.source,
    columns: spec.columns.map((x) => (x.agg ? `${x.field}:${x.agg}` : x.field)),
    filters: spec.filters.map((f) => describeFilter(spec.source, f, ctx.today)),
    rows: r.rows.length,
    truncated: r.truncated,
  });
  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${csvFilename(name, ctx.today)}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const starter = q.get("starter");
  if (starter) {
    let ctx;
    try {
      ctx = await getContext();
    } catch {
      return new Response("Sign in again", { status: 401 });
    }
    const st = starters(ctx.today).find((x) => x.key === starter);
    if (!st) return new Response("Not found", { status: 404 });
    return exportCsv(st.spec, st.name);
  }
  const id = Number(q.get("id"));
  if (!Number.isInteger(id) || id <= 0) return new Response("Not found", { status: 404 });
  let ctx;
  try {
    ctx = await getContext();
  } catch {
    return new Response("Sign in again", { status: 401 });
  }
  const [saved] = await ctx.db.select().from(s.savedReports).where(and(eq(s.savedReports.practiceId, ctx.practiceId), eq(s.savedReports.id, id)));
  if (!saved) return new Response("Not found", { status: 404 });
  return exportCsv(saved.spec, saved.name);
}

export async function POST(req: Request) {
  const form = await req.formData();
  let spec: unknown;
  try {
    spec = JSON.parse(String(form.get("spec") ?? ""));
  } catch {
    return new Response("Bad report", { status: 400 });
  }
  const name = String(form.get("name") ?? "").slice(0, 120) || "Custom report";
  return exportCsv(spec, name);
}
