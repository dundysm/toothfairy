import { getDb } from "@/db";
import { unsubscribeByToken } from "@/db/email";

/*
 * The List-Unsubscribe header's link. Mail apps (Gmail, Apple Mail…) POST here
 * when the patient presses their built-in "Unsubscribe" (RFC 8058 one-click),
 * so it unsubscribes right away. A GET (someone pasting the link) goes to the
 * page that asks first.
 */

export async function POST(_req: Request, { params }: RouteContext<"/api/email/unsubscribe/[token]">) {
  const { token } = await params;
  const r = await unsubscribeByToken(await getDb(), token);
  return new Response(r ? "Unsubscribed" : "Link not found", { status: r ? 200 : 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

export async function GET(req: Request, { params }: RouteContext<"/api/email/unsubscribe/[token]">) {
  const { token } = await params;
  return Response.redirect(new URL(`/u/${encodeURIComponent(token)}`, req.url), 303);
}
