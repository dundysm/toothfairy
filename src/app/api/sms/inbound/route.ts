import { receiveText } from "@/jobs/inbound";
import { practiceForNumber, twiml, verifyWebhook } from "../webhook";

/** A patient texted the practice's number. Point the number's "a message comes in" webhook here (HTTP POST). */
export async function POST(req: Request) {
  const v = await verifyWebhook(req, "/api/sms/inbound");
  if (!v.ok) return v.response;
  const from = v.params.get("From");
  if (!from) return new Response("Missing From", { status: 400 });
  const practice = await practiceForNumber(v.db, v.params.get("To"));
  if (!practice) return new Response("No practice uses this number", { status: 404 });
  const media = Number(v.params.get("NumMedia") ?? 0);
  const body = (v.params.get("Body") ?? "") + (media > 0 ? `${v.params.get("Body") ? "\n" : ""}[${media} picture${media === 1 ? "" : "s"} sent — not saved; ask them to email or bring it in]` : "");
  await receiveText(v.db, practice, { from, body, externalId: v.params.get("MessageSid") ?? v.params.get("SmsSid") ?? null });
  return twiml(); // replies go out through the API (so they're recorded), not in the webhook response
}
