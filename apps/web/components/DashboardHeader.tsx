"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { formatUsd } from "@serve/shared";
import { Logo } from "./Logo";

const shared = [
  ["/dashboard/keys", "API keys"],
  ["/dashboard/usage", "Usage"],
  ["/dashboard/requests", "Requests"],
  ["/dashboard/billing", "Billing"],
  ["/dashboard/settings", "Settings"],
] as const;
const ai = [
  ["/dashboard", "Overview"],
  ["/dashboard/playground", "Playground"],
  ["/dashboard/models", "Models"],
] as const;
const mail = [["/dashboard/mail", "Sending domains"]] as const;

export function DashboardHeader({ balance }: { balance: number }) {
  const path = usePathname();
  const params = useSearchParams();
  const common = shared.find(([href]) => path === href);
  const isMail = path === "/dashboard/mail" ||
    (!ai.some(([href]) => href === path) && params.get("workspace") === "mail");
  const query = isMail ? { workspace: "mail" } : {};
  const billing = { pathname: "/dashboard/billing", query } as const;
  const low = balance < 10_000;

  return (
    <>
      <header className="border-b border-border bg-surface">
        <div className="mx-auto max-w-6xl px-4 sm:px-6">
          <div className="flex items-center justify-between gap-2 py-3">
            <Link className="hidden sm:block" href="/" aria-label="Serve home"><Logo /></Link>
            <nav aria-label="Workspace" className="mr-auto flex gap-1 rounded-xl border border-border bg-bg p-1 sm:ml-4">
              {(["ai", "mail"] as const).map((product) => {
                const active = (product === "mail") === isMail;
                const home = product === "mail" ? "/dashboard/mail" : "/dashboard";
                return (
                  <Link key={product} aria-current={active ? "true" : undefined}
                    href={active ? { pathname: path, search: params.toString() } :
                      { pathname: common?.[0] ?? home, query: product === "mail" && common ? { workspace: product } : {} }}
                    className={`flex items-center gap-1.5 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors focus-visible:outline-indigo-400 sm:px-4 ${active ? "bg-indigo-500/20 text-indigo-200 ring-1 ring-inset ring-indigo-400/40" : "text-zinc-400 hover:bg-zinc-900 hover:text-white"}`}>
                    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
                      {product === "ai" ? <path d="M10 3q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9ZM19 2v6m-3-3h6" /> :
                        <><rect x="2" y="4" width="20" height="16" rx="3"/><path d="m3 6 9 7 9-7"/></>}
                    </svg>
                    {product === "ai" ? "AI" : "Mail"}
                  </Link>
                );
              })}
            </nav>
            <Link href={billing} title="Shared credit balance" className={`font-mono text-xs sm:text-sm ${low ? "text-amber-400" : "text-zinc-300"}`}>{formatUsd(balance, 4)}</Link>
            <form action="/auth/signout" method="post" className="sm:ml-4">
              <button className="whitespace-nowrap text-xs text-muted hover:text-white">Sign out</button>
            </form>
          </div>
          <nav aria-label={isMail ? "Mail navigation" : "AI navigation"} className="flex flex-wrap gap-x-4 sm:gap-x-5">
            {[...(isMail ? mail : ai), ...shared].map(([href, label]) => {
              const active = path === href || path.startsWith(`${href}/`) && href !== "/dashboard";
              return <Link key={href} href={{ pathname: href, query: href === "/dashboard/mail" ? {} : query }}
                aria-current={active ? "page" : undefined}
                className={`shrink-0 border-b-2 py-3 text-sm ${active ? "border-indigo-400 text-white" : "border-transparent text-zinc-400 hover:text-white"}`}>{isMail && href === "/dashboard/keys" ? "Integrations" : label}</Link>;
            })}
          </nav>
        </div>
      </header>
      {low && <div className="bg-amber-950/30 p-2 text-center text-sm text-amber-300">Your shared balance is low. <Link href={billing} className="underline">Top up</Link></div>}
    </>
  );
}
