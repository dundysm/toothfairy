import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { PrintButton } from "@/components/print-button";
import { StatementDocument } from "@/components/statement-document";
import { audit, getContext } from "@/lib/session";
import { getStatements } from "@/server/billing";

/*
 * Patient statements, one per page (see StatementDocument). A run's emailed/texted
 * statements are left out unless ?all=1.
 */

export const metadata: Metadata = { title: "Statements (print)" };
type Props = PageProps<"/billing/statements/print">;

export default function PrintStatementsPage({ searchParams }: Props) {
  return (
    <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
      <PrintStatements searchParams={searchParams} />
    </Suspense>
  );
}

async function PrintStatements({ searchParams }: Pick<Props, "searchParams">) {
  const sp = await searchParams;
  const ctx = await getContext();
  if (!ctx.can("ledger.view")) return <NoAccess role={ctx.user.role} what="statements" />;
  const id = Number(sp.id);
  const batch = typeof sp.batch === "string" ? sp.batch : null;
  if (!batch && !(Number.isInteger(id) && id > 0)) notFound();
  const all = await getStatements(ctx, batch ? { batch } : { id });
  if (!all.length) notFound();
  const rows = batch && sp.all !== "1" ? all.filter((r) => r.statement.method === "print") : all;
  const sentOnline = all.length - rows.length;
  const fellBack = batch ? rows.filter((r) => (r.guarantor.statementByEmail || r.guarantor.statementByText) && r.statement.method === "print") : [];
  await audit(ctx, "print", "statements", rows.length === 1 ? rows[0].statement.id : null, { count: rows.length, batch });

  return (
    <div className="mx-auto max-w-[8.5in] p-6 print:max-w-none print:p-0">
      <div className="mb-4 flex items-center gap-3 print:hidden">
        <Link href="/billing/statements" className="text-xs text-muted hover:underline">← Statements</Link>
        <span className="text-xs text-muted">
          {rows.length} statement{rows.length === 1 ? "" : "s"} to print
          {sentOnline > 0 && (
            <>
              {" "}· {sentOnline} sent by email or text (<Link className="underline" href={`/billing/statements/print?batch=${batch}&all=1`}>print those too</Link>)
            </>
          )}
        </span>
        {rows.length > 0 && <div className="ml-auto"><PrintButton /></div>}
      </div>
      {!rows.length && <p className="card p-6 text-center text-[13px] text-muted">Every statement in this run was sent by email or text. Nothing to print.</p>}
      {fellBack.length > 0 && (
        <p className="mb-4 rounded-md bg-warn-soft px-3 py-2 text-[12px] text-warn print:hidden">
          Chose emailed or texted statements but couldn&apos;t get them, so they&apos;re printed here: {fellBack.map((r) => `${r.guarantor.firstName} ${r.guarantor.lastName}`).join(", ")}. Check their email, mobile number and text consent on Patient info.
        </p>
      )}
      <div className="flex flex-col gap-6 print:gap-0">
        {rows.map(({ statement: st, guarantor: g }) => (
          <StatementDocument key={st.id} practice={ctx.practice} st={st} g={g} />
        ))}
      </div>
    </div>
  );
}
