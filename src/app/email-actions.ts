"use server";

import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { schema as s } from "@/db";
import { suppress, unsuppress } from "@/db/email";
import { emailIdentity } from "@/jobs/deliver";
import { getTransport } from "@/jobs/transport";
import { EMAIL_RE, normalEmail, renderEmail } from "@/lib/email";
import { audit, requirePermission } from "@/lib/session";

/* Practice settings → Email: sending identity, a test email, and the blocked-address list. */

export type EmailResult = { ok: true; message?: string } | { ok: false; error: string };

function fail(e: unknown): EmailResult {
  unstable_rethrow(e);
  if (e instanceof z.ZodError) return { ok: false, error: e.issues[0].message };
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

const optEmail = (label: string) =>
  z
    .string()
    .trim()
    .max(200)
    .refine((v) => !v || EMAIL_RE.test(v), `${label}: enter an email address like hello@yourpractice.com`)
    .transform((v) => (v ? v : null));

const settingsInput = z.object({
  fromName: z.string().trim().max(80).refine((v) => !/[\r\n<>"]/.test(v), "The sender name can't contain quotes or angle brackets"),
  fromAddress: optEmail("From address"),
  replyTo: optEmail("Reply-to"),
});

export async function saveEmailSettings(input: z.input<typeof settingsInput>): Promise<EmailResult> {
  try {
    const ctx = await requirePermission("practice.manage");
    const v = settingsInput.parse(input);
    await ctx.db
      .update(s.practices)
      .set({ emailFromName: v.fromName || null, emailFromAddress: v.fromAddress, emailReplyTo: v.replyTo })
      .where(eq(s.practices.id, ctx.practiceId));
    await audit(ctx, "update", "email_settings", ctx.practiceId, { fromAddress: v.fromAddress, replyTo: v.replyTo });
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Send a sample patient email to the signed-in staff member. Not recorded as a patient communication. */
export async function sendTestEmail(): Promise<EmailResult> {
  try {
    const ctx = await requirePermission("practice.manage");
    const transport = getTransport("email");
    const p = ctx.practice;
    const id = emailIdentity(p);
    const body = `Hi ${ctx.user.name.split(" ")[0]},\n\nThis is a test email from ${p.name}. Patient emails (reminders, follow-ups, statements) will look like this.\n\nThank you,\n${p.name}`;
    const rendered = renderEmail({ practice: p, subject: `Test email from ${p.name}`, body, unsubscribeUrl: null });
    const r = await transport.send({
      channel: "email",
      to: ctx.user.email,
      subject: `Test email from ${p.name}`,
      body: rendered.text,
      html: rendered.html,
      from: id.from,
      replyTo: id.replyTo,
      messageId: `<tf.test.${randomBytes(6).toString("hex")}@${id.domain}>`,
    });
    await audit(ctx, "test", "email_settings", ctx.practiceId, { ok: r.ok, transport: r.transport });
    if (!r.ok) throw new Error(r.error);
    return { ok: true, message: r.transport === "dev-outbox" ? `Dev outbox: nothing was sent. (It would have gone to ${ctx.user.email}.)` : `Sent to ${ctx.user.email}. Check that inbox (and its spam folder).` };
  } catch (e) {
    return fail(e);
  }
}

export async function blockEmailAddress(email: string): Promise<EmailResult> {
  try {
    const ctx = await requirePermission("practice.manage");
    const addr = normalEmail(z.string().max(200).parse(email));
    if (!EMAIL_RE.test(addr)) throw new Error("Enter an email address");
    const r = await suppress(ctx.db, ctx.practiceId, addr, "manual", { userId: ctx.user.id, actor: ctx.user.name });
    if (!r.created) throw new Error("That address is already blocked");
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function unblockEmailAddress(suppressionId: number): Promise<EmailResult> {
  try {
    const ctx = await requirePermission("practice.manage");
    const row = await unsuppress(ctx.db, ctx.practiceId, z.number().int().positive().parse(suppressionId), { id: ctx.user.id, name: ctx.user.name });
    if (!row) throw new Error("Not found");
    refresh();
    return { ok: true, message: `${row.email} can get email again${row.consentOffPatientIds.length ? ` ("Email OK" is back on for ${row.consentOffPatientIds.length} patient${row.consentOffPatientIds.length === 1 ? "" : "s"})` : ""}.` };
  } catch (e) {
    return fail(e);
  }
}
