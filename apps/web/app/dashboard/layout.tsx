import Link from "next/link";
import { redirect } from "next/navigation";
import { formatUsd } from "@serve/shared";
import { getAccount } from "@/lib/supabase/server";
import { NavLink } from "@/components/NavLink";
import { Logo } from "@/components/Logo";

const NAV = [
  { href: "/dashboard", label: "Overview" },
  { href: "/dashboard/playground", label: "Playground" },
  { href: "/dashboard/keys", label: "API keys" },
  { href: "/dashboard/models", label: "Models" },
  { href: "/dashboard/mail", label: "Mail" },
  { href: "/dashboard/usage", label: "Usage" },
  { href: "/dashboard/requests", label: "Requests" },
  { href: "/dashboard/billing", label: "Billing" },
  { href: "/dashboard/settings", label: "Settings" },
] as const;

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const account = await getAccount();
  // Middleware already gates /dashboard, but an authenticated user whose
  // account row is missing would otherwise hit null-reference errors on
  // every page.
  if (!account) redirect("/login");

  const lowBalance = account.balance_micro_usd < 10_000; // under $0.01

  return (
    <div className="min-h-screen">
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-3">
          <div className="flex items-center gap-8">
            <Link href="/" aria-label="Serve home">
              <Logo />
            </Link>
            <nav className="hidden gap-1 sm:flex">
              {NAV.map((item) => (
                <NavLink key={item.href} href={item.href}>
                  {item.label}
                </NavLink>
              ))}
            </nav>
          </div>

          <div className="flex items-center gap-4">
            <Link
              href="/dashboard/billing"
              className={`text-sm font-mono ${lowBalance ? "text-amber-400" : "text-zinc-300"}`}
              title="Credit balance"
            >
              {formatUsd(account.balance_micro_usd, 4)}
            </Link>
            <form action="/auth/signout" method="post">
              <button type="submit" className="text-xs text-muted hover:text-zinc-100">
                Sign out
              </button>
            </form>
          </div>
        </div>

        <nav className="flex gap-1 overflow-x-auto border-t border-border px-6 py-2 sm:hidden">
          {NAV.map((item) => (
            <NavLink key={item.href} href={item.href}>
              {item.label}
            </NavLink>
          ))}
        </nav>
      </header>

      {lowBalance && (
        <div className="border-b border-amber-900/50 bg-amber-950/30 px-6 py-2.5 text-center text-sm text-amber-300">
          Your credit is nearly exhausted. API requests will start failing.{" "}
          <Link href="/dashboard/billing" className="underline">Top up</Link>
        </div>
      )}

      <main className="mx-auto max-w-6xl px-6 py-8">{children}</main>
    </div>
  );
}
