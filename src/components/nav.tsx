import Image from "next/image";
import Link from "next/link";
import { Suspense } from "react";
import { logout } from "@/app/auth-actions";
import { ROLE_LABEL } from "@/lib/permissions";
import { getContext } from "@/lib/session";
import { unreadTotal } from "@/db/texting";
import { NAV_ITEMS } from "./nav-items";
import { NavLinks, NavLinksActive } from "./nav-links";

/*
 * The logo is static shell. Links (filtered by role) and the signed-in user
 * read the session, so they stream in under Suspense.
 */
export function Nav() {
  return (
    <nav className="flex w-52 shrink-0 flex-col bg-brand-night text-nav-ink print:hidden">
      <Link href="/schedule" className="flex items-center gap-2 px-3 py-3">
        <Image src="/brand/mark.png" alt="" width={40} height={40} className="h-10 w-10" priority />
        <span className="text-[16px] font-semibold tracking-tight">Toothfairy</span>
      </Link>
      <Suspense fallback={<NavLinks path="" items={NAV_ITEMS.filter((i) => !i.perm)} />}>
        <NavBody />
      </Suspense>
    </nav>
  );
}

async function NavBody() {
  const ctx = await getContext({ allowMustChange: true, allowMfaSetup: true });
  const unread = ctx.can("messages.send") ? await unreadTotal(ctx.db, ctx.practiceId) : 0;
  const items = NAV_ITEMS.filter((i) => !i.perm || ctx.can(i.perm)).map((i) => (i.href === "/messages" && unread ? { ...i, badge: unread } : i));
  return (
    <>
      <NavLinksActive items={items} />
      <div className="mt-auto border-t border-nav-line px-3 py-3">
        <Link href="/account" className="block rounded-md px-1.5 py-1 hover:bg-nav-hover">
          <div className="truncate text-[13px] font-medium">{ctx.user.name}</div>
          <div className="truncate text-[11px] text-nav-muted">{ROLE_LABEL[ctx.user.role]} · {ctx.practice.name}</div>
        </Link>
        <form action={logout}>
          <button className="mt-1 w-full rounded-md px-1.5 py-1 text-left text-[12px] text-nav-muted hover:bg-nav-hover hover:text-nav-ink">Sign out</button>
        </form>
      </div>
    </>
  );
}
