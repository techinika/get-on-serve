"use client";

import Link from "next/link";
import type { Route } from "next";
import { usePathname } from "next/navigation";

/**
 * Nav item with active styling. Client-only because it reads the pathname;
 * keeping it isolated means the dashboard layout itself stays a Server
 * Component.
 *
 * `href` is typed as `Route` rather than `string` so typedRoutes can verify
 * every nav destination actually exists at build time.
 */
export function NavLink({ href, children }: { href: Route; children: React.ReactNode }) {
  const pathname = usePathname();
  // Exact match for /dashboard, prefix match for sub-sections, so
  // /dashboard/keys doesn't also light up "Overview".
  const active = href === "/dashboard" ? pathname === href : pathname.startsWith(href);

  return (
    <Link
      href={href}
      className={`shrink-0 rounded-md px-3 py-1.5 text-sm transition-colors ${
        active ? "bg-zinc-800 text-zinc-100" : "text-muted hover:text-zinc-200"
      }`}
    >
      {children}
    </Link>
  );
}
