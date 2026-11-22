/*
 * Clinical note templates.
 *
 *   {{Anesthetic: Lidocaine 2% 1:100k epi | Articaine 4% 1:100k epi | None}}   -> pick one
 *   {{Carpules}}                                                             -> free text
 *   {{procedures}}                                                           -> today's completed procedures
 *
 * Everything else is copied as written.
 */

export type Segment =
  | { kind: "text"; text: string }
  | { kind: "choice"; key: string; label: string; options: string[] }
  | { kind: "input"; key: string; label: string }
  | { kind: "procedures"; key: string };

const TOKEN = /\{\{\s*([^{}]+?)\s*\}\}/g;

export function parseTemplate(body: string): Segment[] {
  const out: Segment[] = [];
  let last = 0;
  let n = 0;
  for (const m of body.matchAll(TOKEN)) {
    if (m.index! > last) out.push({ kind: "text", text: body.slice(last, m.index) });
    const inner = m[1];
    const key = `p${n++}`;
    const colon = inner.indexOf(":");
    if (inner.trim().toLowerCase() === "procedures") out.push({ kind: "procedures", key });
    else if (colon > 0 && inner.slice(colon + 1).includes("|")) {
      out.push({
        kind: "choice",
        key,
        label: inner.slice(0, colon).trim(),
        options: inner.slice(colon + 1).split("|").map((o) => o.trim()).filter(Boolean),
      });
    } else out.push({ kind: "input", key, label: inner.trim() });
    last = m.index! + m[0].length;
  }
  if (last < body.length) out.push({ kind: "text", text: body.slice(last) });
  return out;
}

/** Prompts the user still has to answer. */
export function missingPrompts(segments: Segment[], values: Record<string, string>): string[] {
  return segments
    .filter((s): s is Extract<Segment, { kind: "choice" | "input" }> => s.kind === "choice" || s.kind === "input")
    .filter((s) => !values[s.key]?.trim())
    .map((s) => s.label);
}

export function fillTemplate(segments: Segment[], values: Record<string, string>, procedures: string[] = []): string {
  return segments
    .map((s) => {
      if (s.kind === "text") return s.text;
      if (s.kind === "procedures") return procedures.length ? procedures.join("; ") : "(no procedures completed today)";
      return values[s.key]?.trim() || `[${s.label}: not recorded]`;
    })
    .join("");
}
