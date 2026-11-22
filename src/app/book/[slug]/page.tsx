import { Suspense } from "react";
import type { Metadata } from "next";
import Image from "next/image";
import { connection } from "next/server";
import { getDb } from "@/db";
import { activeBookingTypes, practiceBySlug } from "@/db/booking";
import { todayISO } from "@/lib/dates";
import { BookingFlow } from "./booking-flow";

export const metadata: Metadata = { title: "Book an appointment" };

export default function BookPage({ params }: PageProps<"/book/[slug]">) {
  return (
    <div className="min-h-screen bg-bg">
      <Suspense fallback={<p className="p-8 text-center text-muted">Loading…</p>}>
        <Book params={params} />
      </Suspense>
      <footer className="flex items-center justify-center gap-1.5 py-6 text-[11px] text-muted">
        <Image src="/brand/mark.png" alt="" width={18} height={18} className="rounded" />
        Online booking by Toothfairy
      </footer>
    </div>
  );
}

async function Book({ params }: { params: PageProps<"/book/[slug]">["params"] }) {
  await connection();
  const { slug } = await params;
  const db = await getDb();
  const practice = await practiceBySlug(db, slug);
  if (!practice) {
    return (
      <div className="mx-auto max-w-md px-4 pt-20 text-center">
        <h1 className="text-[18px] font-semibold">Online booking isn&apos;t available</h1>
        <p className="mt-2 text-[14px] text-muted">Please call the office to make an appointment.</p>
      </div>
    );
  }
  const types = await activeBookingTypes(db, practice.id);
  return (
    <BookingFlow
      slug={slug}
      practice={{ name: practice.name, phone: practice.phone, message: practice.bookingMessage, autoConfirm: practice.bookingAutoConfirm }}
      types={types.map((t) => ({ id: t.id, name: t.name, description: t.description, minutes: t.minutes, audience: t.audience }))}
      today={todayISO(practice.timezone)}
    />
  );
}
