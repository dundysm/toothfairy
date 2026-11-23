import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { and, eq } from "drizzle-orm";
import { schema as s } from "@/db";
import { NoAccess } from "@/components/no-access";
import { emailIdentity } from "@/jobs/deliver";
import { renderEmail } from "@/lib/email";
import { getContext } from "@/lib/session";

export const metadata: Metadata = { title: "Email" };

/* One email as the patient got it: the HTML version, rebuilt from the saved text (practice details as they are today). */
export default function EmailPage({ params }: PageProps<"/messages/email/[id]">) {
  return (
    <div className="p-6">
      <Suspense fallback={<div className="text-muted">Loading…</div>}>
        <EmailView params={params} />
      </Suspense>
    </div>
  );
}

const STATUS: Record<string, string> = { queued: "Queued", sent: "Sent", delivered: "Delivered", failed: "Not sent", logged: "Logged", received: "Received" };

async function EmailView({ params }: { params: PageProps<"/messages/email/[id]">["params"] }) {
  const ctx = await getContext();
  if (!ctx.can("patients.view")) return <NoAccess role={ctx.user.role} what="patient messages" />;
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) notFound();
  const [row] = await ctx.db
    .select({ m: s.communications, first: s.patients.firstName, last: s.patients.lastName })
    .from(s.communications)
    .leftJoin(s.patients, eq(s.patients.id, s.communications.patientId))
    .where(and(eq(s.communications.practiceId, ctx.practiceId), eq(s.communications.id, id), eq(s.communications.channel, "email")));
  if (!row?.m.body) notFound();
  const { m } = row;
  const who = emailIdentity(ctx.practice);
  const { html } = renderEmail({ practice: ctx.practice, subject: m.subject ?? "", body: m.body!, unsubscribeUrl: m.unsubscribeHash ? "#unsubscribe" : null });
  const when = m.createdAt.toLocaleString("en-US", { timeZone: ctx.practice.timezone, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  return (
    <div className="flex max-w-3xl flex-col gap-3">
      <div className="text-xs text-muted">
        {m.patientId ? <Link className="hover:underline" href={`/patients/${m.patientId}?tab=recall`}>← {row.first} {row.last}</Link> : <Link className="hover:underline" href="/recall/reminders">← Reminders</Link>}
      </div>
      <section className="card overflow-hidden">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 border-b border-line px-4 py-3 text-[13px]">
          <dt className="text-muted">From</dt><dd>{who.from ?? <span className="text-warn">no From address set</span>}</dd>
          {who.replyTo && <><dt className="text-muted">Reply-to</dt><dd>{who.replyTo}</dd></>}
          <dt className="text-muted">To</dt><dd>{m.toAddress}</dd>
          <dt className="text-muted">Subject</dt><dd className="font-medium">{m.subject}</dd>
          <dt className="text-muted">Status</dt>
          <dd>
            {m.transport === "dev-outbox" ? <span className="chip bg-warn-soft text-warn">Dev outbox: not sent</span> : STATUS[m.status] ?? m.status} · {when}
            {m.error && <div className="text-[12px] text-danger">{m.error}</div>}
          </dd>
        </dl>
        <iframe title="Email preview" srcDoc={html} sandbox="" className="h-[640px] w-full border-0 bg-[#f4f3f8]" />
      </section>
      <p className="text-[11px] text-muted">Shown with today&apos;s practice name and address. The unsubscribe link in the real email is unique to it and isn&apos;t shown here.</p>
    </div>
  );
}
