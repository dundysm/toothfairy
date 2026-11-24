import { Suspense } from "react";
import type { Metadata } from "next";
import Image from "next/image";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb, schema as s } from "@/db";
import { statementByToken, statementSessionMatches } from "@/db/estatements";
import { payable, paymentsForStatement, syncOnlinePayment } from "@/db/online-payments";
import { getProcessor } from "@/jobs/payments";
import { BirthDateGate } from "@/components/birth-date-gate";
import { PrintButton } from "@/components/print-button";
import { StatementDocument } from "@/components/statement-document";
import { money } from "@/lib/money";
import { publicBaseUrl } from "@/server/recall";
import { confirmStatementBirthDate } from "../actions";
import { PayBox } from "./pay-box";

export const metadata: Metadata = { title: "Your statement", robots: { index: false, follow: false } };

export default function StatementPage({ params, searchParams }: PageProps<"/s/[token]">) {
  return (
    <div className="min-h-screen bg-bg print:bg-white">
      <Suspense fallback={<p className="p-8 text-center text-muted">Loading…</p>}>
        <View params={params} searchParams={searchParams} />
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

async function View({ params, searchParams }: Pick<PageProps<"/s/[token]">, "params" | "searchParams">) {
  await connection();
  const { token } = await params;
  const sp = await searchParams;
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

  const baseUrl = await publicBaseUrl();
  const processor = getProcessor(baseUrl);
  // back from checkout: make sure the payment is recorded even if the processor's webhook hasn't arrived yet
  let justPaid: { amountCents: number; status: string } | null = null;
  const paidId = Number(sp.paid);
  if (Number.isInteger(paidId) && paidId > 0) {
    const [op] = await db.select().from(s.onlinePayments).where(and(eq(s.onlinePayments.id, paidId), eq(s.onlinePayments.statementId, st.id)));
    if (op) justPaid = { amountCents: op.amountCents, status: await syncOnlinePayment(db, processor, op, practice.paymentsAccountId) };
  }
  const paid = await paymentsForStatement(db, st.id);
  const canPay = practice.onlinePaymentsEnabled && processor.name !== "none";
  const { balanceCents, suggestedCents } = await payable(db, st);

  return (
    <main className="mx-auto flex max-w-[8.5in] flex-col gap-4 px-3 pt-6 sm:px-6 print:max-w-none print:p-0">
      {justPaid && (
        <div role="status" className={`rounded-md px-4 py-3 text-[14px] print:hidden ${justPaid.status === "paid" ? "bg-accent-soft text-accent" : "bg-warn-soft text-warn"}`}>
          {justPaid.status === "paid"
            ? `Thank you! Your payment of ${money(justPaid.amountCents)} was received.`
            : justPaid.status === "pending"
              ? `Your payment of ${money(justPaid.amountCents)} is being processed. It will show here shortly.`
              : `That payment didn't go through. Nothing was charged.`}
        </div>
      )}
      {sp.canceled === "1" && !justPaid && <div role="status" className="rounded-md bg-bg px-4 py-3 text-[14px] text-muted print:hidden">Payment canceled. Nothing was charged.</div>}
      <div className="flex flex-wrap items-center gap-3 print:hidden">
        <p className="text-[13px] text-muted">Questions about your bill? Call {practice.name}{call}.</p>
        <div className="ml-auto"><PrintButton /></div>
      </div>
      {paid.length > 0 && (
        <div className="card px-4 py-3 text-[13px] print:hidden">
          <div className="font-medium">Paid online</div>
          {paid.map((p) => (
            <div key={p.id} className="flex justify-between text-muted">
              <span>{p.paidAt!.toLocaleDateString("en-US", { timeZone: practice.timezone, month: "short", day: "numeric", year: "numeric" })}{p.cardLast4 ? ` · card ending ${p.cardLast4}` : ""}</span>
              <span className="tabular-nums">{money(p.amountCents)}</span>
            </div>
          ))}
          <div className="mt-1 text-[12px] text-muted">Balance on your account now: {money(Math.max(0, balanceCents))}</div>
        </div>
      )}
      {canPay && balanceCents >= 100 && <PayBox token={token} suggestedCents={Math.max(100, suggestedCents)} balanceCents={balanceCents} testMode={processor.mode === "test"} />}
      <StatementDocument practice={practice} st={st} g={g} />
    </main>
  );
}
