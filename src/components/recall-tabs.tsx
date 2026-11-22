import Link from "next/link";

const TABS = [
  { key: "list", label: "Recall list", href: "/recall" },
  { key: "unscheduled", label: "Unscheduled treatment", href: "/recall/unscheduled" },
  { key: "asap", label: "ASAP list", href: "/recall/asap" },
  { key: "reminders", label: "Reminders & messages", href: "/recall/reminders" },
  { key: "types", label: "Recall types", href: "/recall/types" },
] as const;

/** Sub-navigation for continuing care and the follow-up lists. Static, so it renders in the shell. */
export function RecallTabs({ active }: { active: (typeof TABS)[number]["key"] }) {
  return (
    <div className="border-b border-line bg-panel px-6 pt-4 print:hidden">
      <h1 className="text-[17px] font-semibold tracking-tight">Recall &amp; follow-up lists</h1>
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
