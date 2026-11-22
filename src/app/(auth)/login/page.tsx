import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { needsSetup } from "@/app/auth-actions";
import { readSession } from "@/lib/session";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in" };

export default function LoginPage({ searchParams }: PageProps<"/login">) {
  return (
    <div className="card w-full max-w-sm p-6 shadow-sm">
      <h1 className="text-[17px] font-semibold tracking-tight">Sign in</h1>
      <p className="mb-5 text-[13px] text-muted">Use the email your practice set up for you.</p>
      <Suspense fallback={<div className="h-48" />}>
        <LoginBody searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function LoginBody({ searchParams }: { searchParams: PageProps<"/login">["searchParams"] }) {
  const sp = await searchParams;
  if (await readSession()) redirect("/schedule");
  if (await needsSetup()) {
    return (
      <div className="text-[13px]">
        <p className="mb-3">No one has been set up yet.</p>
        <Link href="/setup" className="btn btn-primary w-full">Set up your practice</Link>
      </div>
    );
  }
  return <LoginForm next={typeof sp.next === "string" ? sp.next : ""} />;
}
