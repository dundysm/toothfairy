import Link from "next/link";

const TABS = [
  { key: "attention", label: "Follow up", href: "/referrals" },
  { key: "open", label: "All open", href: "/referrals?view=open" },
  { key: "done", label: "Closed", href: "/referrals?view=done" },
  { key: "specialists", label: "Specialists & doctors", href: "/referrals/specialists" },
  { key: "sources", label: "Referral sources", href: "/referrals/sources" },
] as const;

/** Sub-navigation for referrals. Static, so it renders in the shell. */
export function ReferralTabs({ active }: { active: (typeof TABS)[number]["key"] }) {
  return (
    <div className="border-b border-line bg-panel px-6 pt-4 print:hidden">
      <h1 className="text-[17px] font-semibold tracking-tight">Referrals</h1>
      <nav className="mt-2 flex gap-1">
        {TABS.map((t) => (
          <Link
            key={t.key}
            href={t.href}
            className={`-mb-px border-b-2 px-3 py-2 text-[13px] font-medium ${t.key === active ? "border-accent text-accent" : "border-transparent text-muted hover:text-ink"}`}
          >
            {t.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
