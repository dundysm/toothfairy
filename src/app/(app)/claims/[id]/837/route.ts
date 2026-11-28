import { audit, getContext } from "@/lib/session";
import { blocking, checkClaim } from "@/lib/claim-check";
import { generate837D } from "@/lib/x12-837d";
import { getClaim } from "@/server/claims";

/*
 * Download the claim as an X12 837D file for upload to a clearinghouse.
 * Receiver ID/name come from env until a clearinghouse is chosen.
 * Control numbers must be unique per submitter; seconds-since-epoch mod 1e9
 * is unique enough for manual uploads (a real integration keeps a sequence).
 *
 * ?cancel=1 on a voided claim that went out electronically writes the
 * cancellation instead (frequency 8, pointing at the payer's claim number).
 */
export async function GET(req: Request, ctx: RouteContext<"/claims/[id]/837">) {
  const { id } = await ctx.params;
  const c = await getContext();
  if (!c.can("claims.manage")) return new Response("Not allowed", { status: 403 });
  const d = await getClaim(c, Number(id));
  if (!d) return new Response("Not found", { status: 404 });
  const cancel = new URL(req.url).searchParams.get("cancel") === "1";
  const text = (msg: string, status: number) => new Response(msg, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
  if (cancel && (d.claim.status !== "void" || !d.claim.sentAt || d.claim.sendMethod !== "electronic")) return text("Only a voided claim that was sent electronically can be cancelled with the payer.\n", 409);
  if (!cancel && d.claim.status === "void") return text(`Claim #${d.claim.id} is void.\n`, 409);
  const data = cancel ? { ...d.data, frequency: "8" as const, originalPayerClaimNumber: d.claim.payerClaimNumber, remarks: null } : d.data;
  const issues = cancel ? checkClaim(data, { electronic: true }) : d.issues;
  if (blocking(issues)) {
    return new Response(`Claim #${d.claim.id} has problems to fix first:\n\n${issues.filter((i) => i.level === "error").map((i) => `- ${i.where}: ${i.message}`).join("\n")}\n`, {
      status: 422,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  const now = new Date();
  const body = generate837D([data], {
    controlNumber: Math.floor(now.getTime() / 1000) % 1_000_000_000,
    receiverId: process.env.CLEARINGHOUSE_RECEIVER_ID ?? "CLEARINGHOUSE",
    receiverName: process.env.CLEARINGHOUSE_NAME ?? "CLEARINGHOUSE",
    production: process.env.CLEARINGHOUSE_PRODUCTION === "1",
    now,
  });
  await audit(c, cancel ? "export_837d_cancel" : "export_837d", "claim", d.claim.id);
  return new Response(body, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "content-disposition": `attachment; filename="claim-${d.claim.id}-${cancel ? "cancel-" : ""}837d.txt"`,
      "cache-control": "no-store",
    },
  });
}
