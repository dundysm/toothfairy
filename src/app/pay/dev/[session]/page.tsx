import { Suspense } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { eq } from "drizzle-orm";
import { getDb, schema as s } from "@/db";
import { money } from "@/lib/money";

export const metadata: Metadata = { title: "Test checkout", robots: { index: false, follow: false } };

/*
 * Stand-in for the card processor's checkout page while no processor is set
 * up (development only). No card is asked for and nothing is charged; "Pay"
 * completes the payment the same way the processor's webhook would.
 */
export default function DevCheckoutPage({ params }: PageProps<"/pay/dev/[session]">) {
  return (
    <div className="min-h-screen bg-bg">
      <Suspense fallback={<p className="p-8 text-center text-muted">Loading…</p>}>
        <Checkout params={params} />
      </Suspense>
    </div>
  );
}

async function Checkout({ params }: { params: PageProps<"/pay/dev/[session]">["params"] }) {
  await connection();
  if (process.env.NODE_ENV === "production" || process.env.STRIPE_SECRET_KEY) notFound();
  const { session } = await params;
  const db = await getDb();
  const [row] = await db
    .select({ op: s.onlinePayments, practice: s.practices.name })
    .from(s.onlinePayments)
    .innerJoin(s.practices, eq(s.practices.id, s.onlinePayments.practiceId))
    .where(eq(s.onlinePayments.sessionId, session));
  if (!row || row.op.processor !== "dev") notFound();
  const { op } = row;
  return (
    <main className="mx-auto max-w-sm px-4 pt-16">
      <div className="card overflow-hidden">
        <div className="bg-warn-soft px-5 py-2 text-[12px] font-medium text-warn">Test checkout — no card is asked for and nothing is charged</div>
        <div className="p-5">
          <p className="text-xs font-medium tracking-wide text-muted uppercase">Payment to {row.practice}</p>
          <p className="mt-1 text-[28px] font-semibold tabular-nums">{money(op.amountCents)}</p>
          {op.status !== "pending" ? (
            <p className="mt-3 text-[14px] text-muted">This checkout is {op.status}.</p>
          ) : (
            <div className="mt-4 flex flex-col gap-2">
              <form method="post" action={`/pay/dev/${encodeURIComponent(session)}/complete`}>
                <button className="btn btn-primary w-full py-2.5 text-[15px]">Pay {money(op.amountCents)} (test)</button>
              </form>
              <form method="post" action={`/pay/dev/${encodeURIComponent(session)}/cancel`}>
                <button className="btn w-full">Cancel</button>
              </form>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
