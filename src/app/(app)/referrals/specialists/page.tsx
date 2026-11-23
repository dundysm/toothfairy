import { Suspense } from "react";
import type { Metadata } from "next";
import { sql, and, eq } from "drizzle-orm";
import { schema as s } from "@/db";
import { NoAccess } from "@/components/no-access";
import { ReferralTabs } from "@/components/referral-tabs";
import { listContacts } from "@/db/referrals";
import { getContext } from "@/lib/session";
import { ContactsEditor } from "./contacts-editor";

export const metadata: Metadata = { title: "Specialists & doctors" };

export default function SpecialistsPage() {
  return (
    <div className="flex flex-col">
      <ReferralTabs active="specialists" />
      <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
        <Contacts />
      </Suspense>
    </div>
  );
}

async function Contacts() {
  const ctx = await getContext();
  if (!ctx.can("patients.view")) return <NoAccess role={ctx.user.role} what="referrals" />;
  const year = ctx.today.slice(0, 4);
  const [contacts, sentTo, sentUs] = await Promise.all([
    listContacts(ctx.db, ctx.practiceId),
    ctx.db
      .select({ id: s.referrals.contactId, n: sql<number>`count(*)::int` })
      .from(s.referrals)
      .where(and(eq(s.referrals.practiceId, ctx.practiceId), sql`${s.referrals.sentOn} >= ${`${year}-01-01`}`))
      .groupBy(s.referrals.contactId),
    ctx.db
      .select({ id: s.patients.referredByContactId, n: sql<number>`count(*)::int` })
      .from(s.patients)
      .where(and(eq(s.patients.practiceId, ctx.practiceId), sql`${s.patients.referredByContactId} is not null`))
      .groupBy(s.patients.referredByContactId),
  ]);
  return (
    <ContactsEditor
      contacts={contacts.map((c) => ({ id: c.id, name: c.name, practiceName: c.practiceName, specialty: c.specialty, phone: c.phone, fax: c.fax, email: c.email, address: c.address, npi: c.npi, notes: c.notes, active: c.active }))}
      sentTo={Object.fromEntries(sentTo.map((x) => [x.id, x.n]))}
      sentUs={Object.fromEntries(sentUs.map((x) => [x.id ?? 0, x.n]))}
      year={year}
      canEdit={ctx.can("patients.edit")}
    />
  );
}
