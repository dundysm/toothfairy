import Link from "next/link";

const TABS = [
  { key: "log", label: "Prescription log", href: "/prescriptions" },
  { key: "list", label: "Rx list", href: "/prescriptions/list" },
] as const;

/** Sub-navigation for prescriptions. Static, so it renders in the shell. */
export function RxTabs({ active }: { active: (typeof TABS)[number]["key"] }) {
  return (
    <div className="border-b border-line bg-panel px-6 pt-4 print:hidden">
      <h1 className="text-[17px] font-semibold tracking-tight">Prescriptions</h1>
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
