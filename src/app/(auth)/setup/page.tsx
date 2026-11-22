import { Suspense } from "react";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { connection } from "next/server";
import { needsSetup } from "@/app/auth-actions";
import { SetupForm } from "./setup-form";

export const metadata: Metadata = { title: "Set up" };

export default function SetupPage() {
  return (
    <div className="card w-full max-w-md p-6 shadow-sm">
      <h1 className="text-[17px] font-semibold tracking-tight">Set up your practice</h1>
      <p className="mb-5 text-[13px] text-muted">Create the owner account. You can add staff after signing in.</p>
      <Suspense fallback={<div className="h-64" />}>
        <SetupBody />
      </Suspense>
    </div>
  );
}

async function SetupBody() {
  await connection();
  if (!(await needsSetup())) redirect("/login");
  return <SetupForm />;
}
