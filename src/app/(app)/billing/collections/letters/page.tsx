import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Letterhead, addressLines } from "@/components/letterhead";
import { NoAccess } from "@/components/no-access";
import { PrintButton } from "@/components/print-button";
import { letterRows } from "@/db/collections";
import { fillLetter, LETTER_KEYS, LETTER_PAY_DAYS, practiceLetters, type LetterKey } from "@/lib/collections";
import { addDays, formatDate } from "@/lib/dates";
import { money } from "@/lib/money";
import { audit, getContext } from "@/lib/session";

export const metadata: Metadata = { title: "Collection letters (print)" };

/** One letter per page for a #10 window envelope. Printing is logged on each account when the letters are made. */
export default function LettersPage({ searchParams }: PageProps<"/billing/collections/letters">) {
  return (
    <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
      <Letters searchParams={searchParams} />
    </Suspense>
  );
}

async function Letters({ searchParams }: Pick<PageProps<"/billing/collections/letters">, "searchParams">) {
  const ctx = await getContext();
  if (!ctx.can("ledger.view")) return <NoAccess role={ctx.user.role} what="collections" />;
  const sp = await searchParams;
  const letter = LETTER_KEYS.includes(sp.letter as LetterKey) ? (sp.letter as LetterKey) : null;
  const ids = String(sp.ids ?? "")
    .split(",")
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0)
    .slice(0, 500);
  if (!letter || !ids.length) notFound();
  const rows = await letterRows(ctx.db, ctx.practice, ctx.today, ids);
  const tpl = practiceLetters(ctx.practice.collectionLetters)[letter];
  const payBy = addDays(ctx.today, LETTER_PAY_DAYS);
  const practice = ctx.practice;
  await audit(ctx, "print", "collection_letters", null, { letter, count: rows.length });

  return (
    <div className="mx-auto max-w-[8.5in] p-6 print:max-w-none print:p-0">
      <div className="mb-4 flex items-center gap-3 print:hidden">
        <Link href="/billing/collections?view=working" className="text-xs text-muted hover:underline">← Collections</Link>
        <span className="text-xs text-muted">{rows.length} letter{rows.length === 1 ? "" : "s"}</span>
        <div className="ml-auto"><PrintButton /></div>
      </div>
      <div className="flex flex-col gap-6 print:gap-0">
        {rows.map((r) => {
          const vars = {
            first: r.first,
            name: r.name.split(", ").reverse().join(" "),
            account: r.chartNo,
            balance: money(Math.max(0, r.balanceCents)),
            past_due: money(r.over30Cents),
            pay_by: formatDate(payBy, { month: "long", day: "numeric", year: "numeric" }),
            practice: practice.billingName || practice.name,
            phone: practice.phone ?? "the office",
          };
          return (
            <article key={r.guarantorId} className="card flex flex-col gap-4 p-6 text-[13px] leading-relaxed sm:p-10 print:min-h-[10in] print:break-after-page print:rounded-none print:border-0 print:p-0">
              <Letterhead practice={practice} right={<><div>{formatDate(ctx.today, { month: "long", day: "numeric", year: "numeric" })}</div><div>Account: {r.chartNo}</div></>} />
              <div className="mt-2">
                <div className="font-medium">{vars.name}</div>
                {addressLines(r.address).map((l) => <div key={l}>{l}</div>)}
                {!r.address.address1 && <div className="text-danger print:hidden">No mailing address on file</div>}
              </div>
              <h2 className="mt-4 text-[15px] font-semibold">{fillLetter(tpl.title, vars)}</h2>
              {fillLetter(tpl.body, vars)
                .split(/\n{2,}/)
                .map((p, i) => <p key={i} className="whitespace-pre-line">{p}</p>)}
              <table className="mt-2 w-auto text-[12px]">
                <tbody>
                  <tr><td className="pr-6 text-muted">Account balance</td><td className="text-right font-medium tabular-nums">{vars.balance}</td></tr>
                  <tr><td className="pr-6 text-muted">More than 30 days old</td><td className="text-right tabular-nums">{vars.past_due}</td></tr>
                  {r.pendingInsuranceCents > 0 && <tr><td className="pr-6 text-muted">Insurance still expected</td><td className="text-right tabular-nums">{money(r.pendingInsuranceCents)}</td></tr>}
                  <tr><td className="pr-6 text-muted">Last payment</td><td className="text-right tabular-nums">{r.lastPayment ? `${money(r.lastPayment.cents)} on ${formatDate(r.lastPayment.on)}` : "None"}</td></tr>
                </tbody>
              </table>
            </article>
          );
        })}
      </div>
    </div>
  );
}
