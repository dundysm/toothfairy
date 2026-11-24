import { importEra } from "@/db/era";
import { audit, getContext } from "@/lib/session";
import { X12Error } from "@/lib/x12-835";

/* Upload one or more 835 / ERA files (multipart, field "file"). */

const MAX_BYTES = 10 * 1024 * 1024;

export async function POST(req: Request) {
  let ctx;
  try {
    ctx = await getContext();
  } catch {
    return Response.json({ error: "Sign in again" }, { status: 401 });
  }
  if (!ctx.can("claims.manage")) return Response.json({ error: "Your role can't load remittances" }, { status: 403 });
  const form = await req.formData();
  const files = form.getAll("file").filter((f): f is File => f instanceof File);
  if (!files.length) return Response.json({ error: "Pick an 835 file" }, { status: 400 });
  const results: { file: string; added: number[]; duplicates: number[]; warnings: string[]; error?: string }[] = [];
  for (const file of files.slice(0, 20)) {
    if (file.size > MAX_BYTES) {
      results.push({ file: file.name, added: [], duplicates: [], warnings: [], error: "Over 10 MB — ask your clearinghouse for smaller files" });
      continue;
    }
    try {
      const r = await importEra(ctx.db, ctx.practiceId, file.name, await file.text(), ctx.user.id);
      for (const id of r.added) await audit(ctx, "import", "remittance", id, { file: file.name });
      results.push({ file: file.name, ...r });
    } catch (e) {
      if (!(e instanceof X12Error)) throw e;
      results.push({ file: file.name, added: [], duplicates: [], warnings: [], error: e.message });
    }
  }
  return Response.json({ ok: true, results });
}
