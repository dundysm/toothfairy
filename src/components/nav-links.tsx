"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { NavItem } from "./nav-items";

export function NavLinksActive({ items }: { items: NavItem[] }) {
  return <NavLinks path={usePathname()} items={items} />;
}

export function NavLinks({ path, items }: { path: string; items: NavItem[] }) {
  return (
    <ul className="flex flex-col gap-0.5 px-2">
      {items.map((it) => {
        const active = path.startsWith(it.href);
        return (
          <li key={it.href}>
            <Link
              href={it.href}
              className={`flex items-center gap-2.5 rounded-md px-2.5 py-2 text-[13px] font-medium ${
                active ? "bg-nav-active text-white shadow-[inset_2px_0_0_var(--brand-lavender)]" : "text-nav-muted hover:bg-nav-hover hover:text-nav-ink"
              }`}
            >
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d={it.icon} />
              </svg>
              {it.label}
              {it.badge ? <span className="ml-auto rounded-full bg-brand-lavender px-1.5 text-[10px] font-semibold leading-4 text-brand-night" aria-label={`${it.badge} unread`}>{it.badge > 99 ? "99+" : it.badge}</span> : null}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
