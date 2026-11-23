import { recordDelivery } from "@/jobs/inbound";
import { deliveryStatus } from "@/lib/texting";
import { verifyWebhook } from "../webhook";

/** Delivery updates for texts we sent (the StatusCallback on each message). */
export async function POST(req: Request) {
  const v = await verifyWebhook(req, "/api/sms/status");
  if (!v.ok) return v.response;
  const sid = v.params.get("MessageSid") ?? v.params.get("SmsSid");
  const status = deliveryStatus(v.params.get("MessageStatus") ?? v.params.get("SmsStatus") ?? "");
  if (sid && status) {
    const code = v.params.get("ErrorCode");
    await recordDelivery(v.db, sid, status, status === "failed" ? `Not delivered${code ? ` (carrier error ${code})` : ""}` : null);
  }
  return new Response(null, { status: 204 });
}
