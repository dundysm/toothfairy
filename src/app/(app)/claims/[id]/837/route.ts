import { audit, getContext } from "@/lib/session";
import { blocking } from "@/lib/claim-check";
import { generate837D } from "@/lib/x12-837d";
import { getClaim } from "@/server/claims";

/*
 * Download the claim as an X12 837D file for upload to a clearinghouse.
 * Receiver ID/name come from env until a clearinghouse is chosen.
 * Control numbers must be unique per submitter; seconds-since-epoch mod 1e9
 * is unique enough for manual uploads (a real integration keeps a sequence).
 */
export async function GET(_req: Request, ctx: RouteContext<"/claims/[id]/837">) {
  const { id } = await ctx.params;
  const c = await getContext();
  if (!c.can("claims.manage")) return new Response("Not allowed", { status: 403 });
  const d = await getClaim(c, Number(id));
  if (!d) return new Response("Not found", { status: 404 });
  if (blocking(d.issues)) {
    return new Response(`Claim #${d.claim.id} has problems to fix first:\n\n${d.issues.filter((i) => i.level === "error").map((i) => `- ${i.where}: ${i.message}`).join("\n")}\n`, {
      status: 422,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  const now = new Date();
  const body = generate837D([d.data], {
    controlNumber: Math.floor(now.getTime() / 1000) % 1_000_000_000,
    receiverId: process.env.CLEARINGHOUSE_RECEIVER_ID ?? "CLEARINGHOUSE",
    receiverName: process.env.CLEARINGHOUSE_NAME ?? "CLEARINGHOUSE",
    production: process.env.CLEARINGHOUSE_PRODUCTION === "1",
    now,
  });
  await audit(c, "export_837d", "claim", d.claim.id);
  return new Response(body, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "content-disposition": `attachment; filename="claim-${d.claim.id}-837d.txt"`,
      "cache-control": "no-store",
    },
  });
}
