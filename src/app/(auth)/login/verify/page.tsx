import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { getDb } from "@/db";
import { challengeUser } from "@/db/mfa";
import { VerifyForm } from "./verify-form";

export const metadata: Metadata = { title: "Two-step sign-in" };

export default function VerifyPage() {
  return (
    <div className="card w-full max-w-sm p-6 shadow-sm">
      <h1 className="text-[17px] font-semibold tracking-tight">Two-step sign-in</h1>
      <Suspense fallback={<div className="h-40" />}>
        <Verify />
      </Suspense>
    </div>
  );
}

async function Verify() {
  await connection();
  const token = (await cookies()).get("tf_mfa")?.value;
  const row = token ? await challengeUser(await getDb(), token) : null;
  if (!row) {
    return (
      <div className="mt-3 text-[13px]">
        <p className="mb-3 text-muted">Your sign-in timed out.</p>
        <Link href="/login" className="btn btn-primary w-full">Sign in again</Link>
      </div>
    );
  }
  return <VerifyForm name={row.u.name.split(" ")[0]} />;
}
