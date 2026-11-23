import { Suspense } from "react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { getDb } from "@/db";
import { unsubscribeInfo } from "@/db/email";
import { UnsubscribeButton } from "./unsubscribe-button";

export const metadata: Metadata = { title: "Unsubscribe", robots: { index: false, follow: false } };

/* The footer link in patient emails. Asks before unsubscribing (link scanners open links; they don't press buttons). */
export default function UnsubscribePage({ params }: PageProps<"/u/[token]">) {
  return (
    <div className="min-h-screen bg-bg">
      <Suspense fallback={<p className="p-8 text-center text-muted">Loading…</p>}>
        <View params={params} />
      </Suspense>
    </div>
  );
}

async function View({ params }: { params: PageProps<"/u/[token]">["params"] }) {
  await connection();
  const { token } = await params;
  const info = await unsubscribeInfo(await getDb(), token);
  return (
    <main className="mx-auto max-w-sm px-4 pt-16">
      <div className="card p-6">
        {!info ? (
          <>
            <h1 className="text-[18px] font-semibold">Link not found</h1>
            <p className="mt-2 text-[14px] text-muted">This unsubscribe link isn&apos;t valid. Please contact your dental office.</p>
          </>
        ) : (
          <>
            <p className="text-xs font-medium tracking-wide text-muted uppercase">{info.practice}</p>
            <UnsubscribeButton token={token} masked={info.masked} practice={info.practice} phone={info.phone} done={info.done} />
          </>
        )}
      </div>
    </main>
  );
}
