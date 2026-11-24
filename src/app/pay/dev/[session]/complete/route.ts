import { finishDevCheckout } from "../../../dev-checkout";

/* The test checkout's "Pay" (development only). A plain 303 back to the statement, like a real processor's return. */
export async function POST(_req: Request, { params }: RouteContext<"/pay/dev/[session]/complete">) {
  const url = await finishDevCheckout((await params).session, "pay");
  return url ? Response.redirect(url, 303) : new Response("Not found", { status: 404 });
}
