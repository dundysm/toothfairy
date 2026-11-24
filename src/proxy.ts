import { NextResponse, type NextRequest } from "next/server";

/*
 * Optimistic gate only: no cookie -> send to /login. The real check (session
 * row exists, not revoked, not expired, user active, role allows it) happens
 * in getContext() on every page render and server action.
 */

// /c/<token>: appointment confirm links in patient reminders. /api/reminders: cron (checks its own secret).
// /api/sms: the SMS provider's webhooks (each request's signature is checked).
// /u and /api/email/unsubscribe: email unsubscribe links. /api/email/events: provider webhook (checks EMAIL_WEBHOOK_SECRET).
// /s: emailed/texted statements (birth-date check). /pay: the test checkout (development only). /api/payments: Stripe's webhook (signature-checked).
const PUBLIC = ["/login", "/setup", "/c", "/api/reminders", "/api/sms", "/api/email", "/api/payments", "/book", "/forms", "/u", "/s", "/pay"]; // /book: online booking, /forms: patient forms (birth-date check)

export function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  if (PUBLIC.some((p) => pathname === p || pathname.startsWith(p + "/"))) return NextResponse.next();
  if (req.cookies.has("tf_session")) return NextResponse.next();
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = pathname === "/" || pathname === "/schedule" ? "" : `?next=${encodeURIComponent(pathname + search)}`;
  return NextResponse.redirect(url);
}

export const config = {
  // api/import, api/images, api/documents and api/bridge are skipped so large uploads aren't cut off by the proxy's 10 MB body buffer;
  // those routes check the session (or the bridge device token) themselves
  matcher: ["/((?!_next/static|_next/image|api/import|api/images|api/documents|api/bridge|favicon.ico|.*\\.(?:svg|png|jpg|ico|webp)$).*)"],
};
