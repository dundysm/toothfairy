import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { Letterhead } from "@/components/letterhead";
import { NoAccess } from "@/components/no-access";
import { referrerFor, unthanked } from "@/db/referrals";
import { formatDate } from "@/lib/dates";
import { getContext } from "@/lib/session";
import { ThankYouButton } from "./thank-you-button";

export const metadata: Metadata = { title: "Thank-you letter" };

export default function ThanksPage({ searchParams }: PageProps<"/referrals/thanks">) {
  return (
    <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
      <Thanks searchParams={searchParams} />
    </Suspense>
  );
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * Thanks to whoever referred new patients. A patient's letter doesn't name
 * the people they referred (that would tell them who our patients are); a
 * doctor's does, as one provider to another about care.
 */
async function Thanks({ searchParams }: { searchParams: PageProps<"/referrals/thanks">["searchParams"] }) {
  const sp = await searchParams;
  const ctx = await getContext();
  if (!ctx.can("patients.edit")) return <NoAccess role={ctx.user.role} what="thank-you letters" />;
  const patientId = Number(one(sp.patient)) || 0;
  const doctorId = Number(one(sp.doctor)) || 0;
  const kind = patientId ? "patient" : "doctor";
  const who = await referrerFor(ctx.db, ctx.practiceId, kind, patientId || doctorId);
  if (!who) notFound();
  const due = await unthanked(ctx.db, ctx.practiceId, patientId ? { patientId } : { contactId: doctorId });
  const back = patientId ? `/patients/${patientId}?tab=referrals` : "/referrals/sources";
  const greeting = kind === "patient" ? who.firstName : who.name.replace(/^dr\.?\s+/i, "Dr. ");
  const n = due.length;

  return (
    <div className="mx-auto max-w-3xl p-6 print:max-w-none print:p-0">
      <div className="mb-4 flex items-center print:hidden">
        <Link href={back} className="text-xs text-muted hover:underline">← Back</Link>
        <div className="ml-auto">{n > 0 ? <ThankYouButton patientIds={due.map((d) => d.id)} /> : <span className="text-[13px] text-muted">Everyone {who.name} referred has been thanked.</span>}</div>
      </div>
      <article className="card flex flex-col gap-4 p-8 text-[13px] leading-relaxed print:border-0 print:p-0">
        <Letterhead practice={ctx.practice} right={<div>{formatDate(ctx.today)}</div>} />
        <div>
          <div className="font-semibold">{who.name}</div>
          {"practiceName" in who && who.practiceName && <div>{who.practiceName}</div>}
          {who.address.map((l) => <div key={l}>{l}</div>)}
        </div>
        <p>Dear {greeting},</p>
        {kind === "patient" ? (
          <>
            <p>Thank you for recommending {ctx.practice.name} to {n > 1 ? "people you know" : "someone you know"}. There is no greater compliment than a referral from one of our patients, and we will take good care of them.</p>
            <p>We look forward to seeing you at your next visit.</p>
          </>
        ) : (
          <>
            <p>Thank you for referring {due.length ? due.map((d) => d.name).join(", ") : "your patients"} to our office. We appreciate your confidence and will keep you informed of findings and treatment.</p>
            <p>Please don&apos;t hesitate to call us with any questions.</p>
          </>
        )}
        <div className="mt-4">
          <div>With thanks,</div>
          <div className="mt-8">The team at {ctx.practice.name}</div>
        </div>
      </article>
    </div>
  );
}
