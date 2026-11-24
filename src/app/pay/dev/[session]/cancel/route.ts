import { finishDevCheckout } from "../../../dev-checkout";

/* The test checkout's "Cancel" (development only). */
export async function POST(_req: Request, { params }: RouteContext<"/pay/dev/[session]/cancel">) {
  const url = await finishDevCheckout((await params).session, "cancel");
  return url ? Response.redirect(url, 303) : new Response("Not found", { status: 404 });
}
