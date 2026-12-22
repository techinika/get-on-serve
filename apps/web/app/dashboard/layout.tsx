import { redirect } from "next/navigation";
import { getAccount } from "@/lib/supabase/server";
import { DashboardHeader } from "@/components/DashboardHeader";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const account = await getAccount();
  if (!account) redirect("/login");
  return (
    <div className="min-h-screen">
      <DashboardHeader balance={account.balance_micro_usd} />
      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">{children}</main>
    </div>
  );
}
