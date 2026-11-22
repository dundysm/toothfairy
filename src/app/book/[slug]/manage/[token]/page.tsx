import { Suspense } from "react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { getDb } from "@/db";
import { bookingByToken } from "@/db/booking";
import { minToLabel } from "@/lib/dates";
import { friendlyDate } from "@/lib/recall";
import { CancelButton } from "./cancel-button";

export const metadata: Metadata = { title: "Your appointment", robots: { index: false, follow: false } };

export default function ManagePage({ params }: PageProps<"/book/[slug]/manage/[token]">) {
  return (
    <div className="flex min-h-screen items-start justify-center bg-bg px-4 pt-16">
      <div className="card w-full max-w-sm p-6 text-center">
        <Suspense fallback={<p className="text-muted">Loading…</p>}>
          <Manage params={params} />
        </Suspense>
      </div>
    </div>
  );
}

async function Manage({ params }: { params: PageProps<"/book/[slug]/manage/[token]">["params"] }) {
  await connection();
  const { token } = await params;
  const found = await bookingByToken(await getDb(), token);
  if (!found) {
    return (
      <>
        <h1 className="text-[17px] font-semibold">Link not found</h1>
        <p className="mt-2 text-[13px] text-muted">This link isn&apos;t valid. Please call your dental office.</p>
      </>
    );
  }
  const { booking, appt, practice, type, providerName, cancellable } = found;
  const cancelled = appt.status === "cancelled";
  const phone = practice.phone ? <a className="font-medium text-accent" href={`tel:${practice.phone.replace(/[^\d+]/g, "")}`}>{practice.phone}</a> : "the office";
  return (
    <>
      <p className="text-xs font-medium tracking-wide text-muted uppercase">{practice.name}</p>
      <h1 className="mt-3 text-[18px] font-semibold">Hi {booking.firstName}</h1>
      <p className="mt-1 text-[15px]">
        {type.name}
        <br />
        <strong>{friendlyDate(appt.date)} at {minToLabel(appt.startMin)}</strong>
      </p>
      <p className="mt-1 text-[13px] text-muted">{appt.durationMin} minutes with {providerName}</p>
      <div className="mt-4">
        {cancelled ? (
          <p className="rounded-md bg-slate-100 px-3 py-2 text-[13px] text-slate-600">This visit is cancelled.</p>
        ) : appt.pendingApproval ? (
          <p className="rounded-md bg-warn-soft px-3 py-2 text-[13px] text-warn">Waiting for the office to confirm.</p>
        ) : appt.status === "complete" ? (
          <p className="text-[13px] text-muted">This visit has happened. Thanks for coming in!</p>
        ) : (
          <p className="rounded-md bg-accent-soft px-3 py-2 text-[13px] text-accent">You&apos;re booked.</p>
        )}
      </div>
      {cancellable && !cancelled && <div className="mt-4"><CancelButton token={token} /></div>}
      {!cancellable && !cancelled && appt.status !== "complete" && <p className="mt-4 text-[12px] text-muted">It&apos;s too close to the visit to cancel online.</p>}
      <p className="mt-5 text-[13px] text-muted">Need a different time? Call {phone}.</p>
    </>
  );
}
