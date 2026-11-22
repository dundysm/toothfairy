import { Suspense } from "react";
import type { Metadata } from "next";
import Image from "next/image";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { getDb } from "@/db";
import { lastAnswers, packetByToken, patientSnapshot, sessionMatches } from "@/db/forms";
import { prefill } from "@/lib/forms";
import { todayISO } from "@/lib/dates";
import { BirthDateGate, FormRunner } from "./form-runner";

export const metadata: Metadata = { title: "Patient forms", robots: { index: false, follow: false } };

export default function FormsPage({ params }: PageProps<"/forms/[token]">) {
  return (
    <div className="min-h-screen bg-bg">
      <Suspense fallback={<p className="p-8 text-center text-muted">Loading…</p>}>
        <Forms params={params} />
      </Suspense>
      <footer className="flex items-center justify-center gap-1.5 py-6 text-[11px] text-muted">
        <Image src="/brand/mark.png" alt="" width={18} height={18} className="rounded" />
        Secure forms by Toothfairy
      </footer>
    </div>
  );
}

function Notice({ title, text }: { title: string; text: string }) {
  return (
    <div className="mx-auto max-w-md px-4 pt-20 text-center">
      <h1 className="text-[18px] font-semibold">{title}</h1>
      <p className="mt-2 text-[14px] text-muted">{text}</p>
    </div>
  );
}

async function Forms({ params }: { params: PageProps<"/forms/[token]">["params"] }) {
  await connection();
  const { token } = await params;
  const db = await getDb();
  const found = await packetByToken(db, token);
  if (!found) return <Notice title="Link not found" text="This forms link isn't valid. Please ask your dental office for a new one." />;
  const { packet, patient, practice, templates, submitted } = found;
  if (packet.status === "cancelled" || found.expired) return <Notice title="This link has expired" text={`Please ask ${practice.name} for a new one.`} />;
  if (packet.status === "completed") return <Notice title="All done — thank you!" text={`${practice.name} has your forms. See you soon.`} />;
  if (found.locked) return <Notice title="Locked" text={`Too many tries. Please call ${practice.name}${practice.phone ? ` at ${practice.phone}` : ""}.`} />;

  const secret = (await cookies()).get(`tff_${packet.id}`)?.value;
  if (!sessionMatches(packet, secret)) return <BirthDateGate token={token} practice={practice.name} />; // nothing personal shown until the birth date matches

  // past the check: show the forms, prefilled from the chart and last time's answers
  const previous = await lastAnswers(db, patient.id);
  const snap = patientSnapshot(patient);
  return (
    <FormRunner
      token={token}
      practice={practice.name}
      patientName={`${patient.firstName} ${patient.lastName}`}
      today={todayISO(practice.timezone)}
      forms={templates.map((t) => ({
        id: t.id,
        name: t.name,
        description: t.description,
        fields: t.fields,
        requiresSignature: t.requiresSignature,
        done: submitted.has(t.id),
        initial: prefill(t.fields, snap, previous.get(t.key) ?? null),
      }))}
    />
  );
}
