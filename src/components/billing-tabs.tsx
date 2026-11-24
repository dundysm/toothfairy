import Link from "next/link";

const TABS = [
  { key: "day-sheet", label: "Day sheet", href: "/billing/day-sheet" },
  { key: "deposits", label: "Deposits", href: "/billing/deposits" },
  { key: "statements", label: "Statements", href: "/billing/statements" },
  { key: "plans", label: "Payment plans", href: "/billing/plans" },
  { key: "collections", label: "Collections", href: "/billing/collections" },
  { key: "finance", label: "Finance charges", href: "/billing/finance-charges" },
] as const;

/** Sub-navigation for the billing office. Static (no pathname hook), so it renders in the shell. */
export function BillingTabs({ active }: { active: (typeof TABS)[number]["key"] }) {
  return (
    <div className="border-b border-line bg-panel px-6 pt-4 print:hidden">
      <h1 className="text-[17px] font-semibold tracking-tight">Billing</h1>
      <nav className="mt-2 flex flex-wrap gap-x-1">
        {TABS.map((t) => (
          <Link
            key={t.key}
            href={t.href}
            className={`-mb-px shrink-0 border-b-2 px-3 py-2 whitespace-nowrap text-[13px] font-medium ${t.key === active ? "border-accent text-accent" : "border-transparent text-muted hover:text-ink"}`}
          >
            {t.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
