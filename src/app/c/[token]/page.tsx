import { Suspense } from "react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { minToLabel } from "@/lib/dates";
import { friendlyDate } from "@/lib/recall";
import { lookupConfirmToken } from "./lookup";
import { ConfirmButton } from "./confirm-button";

export const metadata: Metadata = { title: "Confirm your appointment", robots: { index: false, follow: false } };

export default function ConfirmPage({ params }: PageProps<"/c/[token]">) {
  return (
    <div className="flex min-h-screen items-start justify-center bg-bg px-4 pt-16">
      <div className="card w-full max-w-sm p-6 text-center shadow-sm">
        <Suspense fallback={<p className="text-muted">Loading…</p>}>
          <Confirm params={params} />
        </Suspense>
      </div>
    </div>
  );
}

async function Confirm({ params }: { params: PageProps<"/c/[token]">["params"] }) {
  await connection();
  const { token } = await params;
  const found = await lookupConfirmToken(token);
  if (!found) {
    return (
      <>
        <h1 className="text-[17px] font-semibold">Link not found</h1>
        <p className="mt-2 text-[13px] text-muted">This confirmation link isn&apos;t valid. Please call your dental office.</p>
      </>
    );
  }
  const { appt, patient, practice, usable } = found;
  const name = patient.preferredName ?? patient.firstName;
  const when = `${friendlyDate(appt.date)} at ${minToLabel(appt.startMin)}`;
  const phone = practice.phone ? <a className="font-medium text-accent" href={`tel:${practice.phone.replace(/[^\d+]/g, "")}`}>{practice.phone}</a> : "the office";
  return (
    <>
      <p className="text-xs font-medium tracking-wide text-muted uppercase">{practice.name}</p>
      <h1 className="mt-3 text-[18px] font-semibold">Hi {name}</h1>
      <p className="mt-1 text-[15px]">Your appointment is <strong>{when}</strong>.</p>
      <div className="mt-5">
        {appt.status === "confirmed" && usable ? (
          <p className="rounded-md bg-accent-soft px-3 py-2.5 text-[14px] font-medium text-accent">You&apos;re confirmed. See you then!</p>
        ) : usable ? (
          <ConfirmButton token={token} />
        ) : (
          <p className="rounded-md bg-warn-soft px-3 py-2.5 text-[13px] text-warn">This appointment can&apos;t be confirmed online any more.</p>
        )}
      </div>
      <p className="mt-5 text-[13px] text-muted">Need to change it? Call {phone}.</p>
    </>
  );
}
