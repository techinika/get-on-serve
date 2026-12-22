import { formatUsd } from "@serve/shared";
import { createClient, getAccount } from "@/lib/supabase/server";
import { TopUp } from "@/components/TopUp";

export const dynamic = "force-dynamic";

export default async function BillingPage() {
  const account = (await getAccount())!;
  const supabase = await createClient();

  const [{ data: ledger }, { data: payments }] = await Promise.all([
    supabase
      .from("ledger_entries")
      .select("kind, amount_micro_usd, balance_after, description, created_at")
      .eq("account_id", account.id)
      .order("created_at", { ascending: false })
      .limit(25),
    supabase
      .from("payments")
      .select("merchant_reference, amount, currency, credit_micro_usd, status, created_at")
      .eq("account_id", account.id)
      .order("created_at", { ascending: false })
      .limit(10),
  ]);

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold">Billing</h1>
        <p className="pt-1 text-sm text-muted">
          Prepaid credit in USD. No subscription, no invoices — you spend only
          what you load.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="card">
          <div className="text-xs uppercase tracking-wide text-muted">Balance</div>
          <div className="pt-1.5 font-mono text-2xl">
            {formatUsd(account.balance_micro_usd, 4)}
          </div>
        </div>
        <div className="card">
          <div className="text-xs uppercase tracking-wide text-muted">Total topped up</div>
          <div className="pt-1.5 font-mono text-2xl">
            {formatUsd(account.lifetime_topup_micro_usd, 2)}
          </div>
        </div>
        <div className="card">
          <div className="text-xs uppercase tracking-wide text-muted">Total spent</div>
          <div className="pt-1.5 font-mono text-2xl">
            {formatUsd(account.lifetime_spend_micro_usd, 4)}
          </div>
        </div>
      </div>

      <TopUp />

      <section>
        <h2 className="pb-3 text-sm font-medium text-muted">Transactions</h2>
        {(ledger ?? []).length === 0 ? (
          <p className="text-sm text-muted">No transactions yet.</p>
        ) : (
          <div className="overflow-hidden rounded-xl border border-border">
            <table className="w-full text-sm">
              <thead className="bg-zinc-900/60 text-left text-xs uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Date</th>
                  <th className="px-4 py-2.5 font-medium">Type</th>
                  <th className="px-4 py-2.5 font-medium">Description</th>
                  <th className="px-4 py-2.5 text-right font-medium">Amount</th>
                  <th className="px-4 py-2.5 text-right font-medium">Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {(ledger ?? []).map((l, i) => (
                  <tr key={i}>
                    <td className="whitespace-nowrap px-4 py-2 text-xs text-muted">
                      {new Date(l.created_at).toLocaleDateString()}
                    </td>
                    <td className="px-4 py-2">
                      <span className="badge capitalize">{l.kind}</span>
                    </td>
                    <td className="px-4 py-2 text-xs text-muted">{l.description}</td>
                    <td
                      className={`px-4 py-2 text-right font-mono text-xs ${
                        l.amount_micro_usd > 0 ? "text-emerald-400" : "text-zinc-300"
                      }`}
                    >
                      {l.amount_micro_usd > 0 ? "+" : ""}
                      {formatUsd(l.amount_micro_usd, 5)}
                    </td>
                    <td className="px-4 py-2 text-right font-mono text-xs text-muted">
                      {formatUsd(l.balance_after, 4)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {(payments ?? []).length > 0 && (
        <section>
          <h2 className="pb-3 text-sm font-medium text-muted">Payments</h2>
          <div className="space-y-2">
            {(payments ?? []).map((p) => (
              <div key={p.merchant_reference} className="card flex items-center justify-between gap-4 py-3">
                <div>
                  <code className="text-xs">{p.merchant_reference}</code>
                  <div className="pt-0.5 text-xs text-muted">
                    {new Date(p.created_at).toLocaleString()}
                  </div>
                </div>
                <div className="text-right">
                  <div className="font-mono text-sm">
                    {p.currency === "USD"
                      ? `$${Number(p.amount).toFixed(2)}`
                      : `${p.currency} ${Number(p.amount).toLocaleString()}`}
                  </div>
                  <div
                    className={`text-xs ${
                      p.status === "completed"
                        ? "text-emerald-400"
                        : p.status === "pending"
                          ? "text-amber-400"
                          : "text-red-400"
                    }`}
                  >
                    {p.status} · {formatUsd(p.credit_micro_usd, 2)} credit
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
