import { Suspense } from "react";
import type { Metadata } from "next";
import Image from "next/image";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { getDb } from "@/db";
import { statementByToken, statementSessionMatches } from "@/db/estatements";
import { BirthDateGate } from "@/components/birth-date-gate";
import { PrintButton } from "@/components/print-button";
import { StatementDocument } from "@/components/statement-document";
import { confirmStatementBirthDate } from "../actions";

export const metadata: Metadata = { title: "Your statement", robots: { index: false, follow: false } };

export default function StatementPage({ params }: PageProps<"/s/[token]">) {
  return (
    <div className="min-h-screen bg-bg print:bg-white">
      <Suspense fallback={<p className="p-8 text-center text-muted">Loading…</p>}>
        <View params={params} />
      </Suspense>
      <footer className="flex items-center justify-center gap-1.5 py-6 text-[11px] text-muted print:hidden">
        <Image src="/brand/mark.png" alt="" width={18} height={18} className="rounded" />
        Secure statements by Toothfairy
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

async function View({ params }: { params: PageProps<"/s/[token]">["params"] }) {
  await connection();
  const { token } = await params;
  const db = await getDb();
  const found = await statementByToken(db, token);
  if (!found) return <Notice title="Link not found" text="This statement link isn't valid. Please call your dental office for a copy." />;
  const { statement: st, guarantor: g, practice } = found;
  const call = practice.phone ? ` at ${practice.phone}` : "";
  if (found.expired) return <Notice title="This link has expired" text={`Please call ${practice.name}${call} for a copy of your statement.`} />;
  if (found.locked) return <Notice title="Locked" text={`Too many tries. Please call ${practice.name}${call}.`} />;

  const secret = (await cookies()).get(`tfs_${st.id}`)?.value;
  if (!statementSessionMatches(st, secret)) {
    // nothing about the account is shown until the birth date matches
    return <BirthDateGate practice={practice.name} title="Your statement" who="the account holder's" confirm={confirmStatementBirthDate.bind(null, token)} />;
  }
  return (
    <main className="mx-auto max-w-[8.5in] px-3 pt-6 sm:px-6 print:max-w-none print:p-0">
      <div className="mb-4 flex flex-wrap items-center gap-3 print:hidden">
        <p className="text-[13px] text-muted">Questions about your bill? Call {practice.name}{call}.</p>
        <div className="ml-auto"><PrintButton /></div>
      </div>
      <StatementDocument practice={practice} st={st} g={g} />
    </main>
  );
}
