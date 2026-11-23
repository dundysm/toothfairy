import type { Permission } from "@/lib/permissions";

export type NavItem = { href: string; label: string; icon: string; perm?: Permission; badge?: number };

export const NAV_ITEMS: NavItem[] = [
  { href: "/schedule", label: "Schedule", perm: "schedule.view", icon: "M8 7V3m8 4V3M4 11h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z" },
  { href: "/patients", label: "Patients", perm: "patients.view", icon: "M16 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm13 9v-1a4 4 0 0 0-3-3.87M16 4.13a3 3 0 0 1 0 5.74" },
  { href: "/messages", label: "Messages", perm: "messages.send", icon: "M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12zM8 11h.01M12 11h.01M16 11h.01" },
  { href: "/recall", label: "Recall & lists", perm: "schedule.view", icon: "M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5m4-1v5l3 2" },
  { href: "/referrals", label: "Referrals", perm: "patients.view", icon: "M7 17 17 7M9 7h8v8M5 12v7h7" },
  { href: "/lab-cases", label: "Lab cases", perm: "schedule.view", icon: "M5 21h14M7 21V9l5-5 5 5v12M10 21v-5h4v5M9 11h6" },
  { href: "/claims", label: "Claims", perm: "ledger.view", icon: "M9 12h6m-6 4h4M5 3h10l4 4v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zm9 0v5h5" },
  { href: "/billing", label: "Billing", perm: "ledger.post", icon: "M3 7h18v10H3zM3 10h18M7 15h3" },
  { href: "/reports", label: "Reports", perm: "reports.view", icon: "M4 20V10m6 10V4m6 16v-7m6 7H2" },
  { href: "/staff", label: "Staff", perm: "staff.manage", icon: "M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-7 10v-1a6 6 0 0 1 12 0v1m2-12 2 2 4-4" },
  { href: "/settings", label: "Practice", perm: "practice.manage", icon: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm7.4-3a7.4 7.4 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2L14.5 3h-5l-.4 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6a7.4 7.4 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2l.4 2.6h5l.4-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z" },
  { href: "/import", label: "Import data", perm: "practice.manage", icon: "M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" },
  { href: "/audit", label: "Audit log", perm: "audit.view", icon: "M9 12h6m-6 4h6M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" },
];
