import Link from "next/link";
import { Suspense } from "react";
import { logout } from "@/app/auth-actions";
import { ROLE_LABEL } from "@/lib/permissions";
import { getContext } from "@/lib/session";
import { NAV_ITEMS } from "./nav-items";
import { NavLinks, NavLinksActive } from "./nav-links";

/*
 * The logo is static shell. Links (filtered by role) and the signed-in user
 * read the session, so they stream in under Suspense.
 */
export function Nav() {
  return (
    <nav className="flex w-52 shrink-0 flex-col border-r border-line bg-panel print:hidden">
      <Link href="/schedule" className="flex items-center gap-2 px-4 py-4">
        <svg viewBox="0 0 24 24" className="h-6 w-6 text-accent" fill="currentColor" aria-hidden>
          <path d="M7.5 2C4.5 2 3 4.3 3 7c0 2.2.8 3.6 1.4 5.3.6 1.8.8 4.2 1.2 6.4.3 1.8.9 3.3 2 3.3 1.4 0 1.6-2.2 2-4.2.3-1.6.8-2.8 2.4-2.8s2.1 1.2 2.4 2.8c.4 2 .6 4.2 2 4.2 1.1 0 1.7-1.5 2-3.3.4-2.2.6-4.6 1.2-6.4C20.2 10.6 21 9.2 21 7c0-2.7-1.5-5-4.5-5-1.9 0-3 .9-4.5.9S9.4 2 7.5 2z" />
        </svg>
        <span className="text-[15px] font-semibold tracking-tight">Toothfairy</span>
      </Link>
      <Suspense fallback={<NavLinks path="" items={NAV_ITEMS.filter((i) => !i.perm)} />}>
        <NavBody />
      </Suspense>
    </nav>
  );
}

async function NavBody() {
  const ctx = await getContext({ allowMustChange: true });
  const items = NAV_ITEMS.filter((i) => !i.perm || ctx.can(i.perm));
  return (
    <>
      <NavLinksActive items={items} />
      <div className="mt-auto border-t border-line px-3 py-3">
        <Link href="/account" className="block rounded-md px-1.5 py-1 hover:bg-bg">
          <div className="truncate text-[13px] font-medium">{ctx.user.name}</div>
          <div className="truncate text-[11px] text-muted">{ROLE_LABEL[ctx.user.role]} · {ctx.practice.name}</div>
        </Link>
        <form action={logout}>
          <button className="mt-1 w-full rounded-md px-1.5 py-1 text-left text-[12px] text-muted hover:bg-bg hover:text-ink">Sign out</button>
        </form>
      </div>
    </>
  );
}
