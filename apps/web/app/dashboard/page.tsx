import Link from "next/link";
import { formatUsd } from "@serve/shared";
import { createClient, getAccount } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export default async function OverviewPage() {
  const account = (await getAccount())!;
  const supabase = await createClient();

  // Pull the last 30 days of aggregates and recent activity in parallel —
  // they're independent, so serialising them would just add latency.
  const [{ data: summary }, { data: recent }, { count: keyCount }] = await Promise.all([
    supabase.rpc("usage_summary", { p_account_id: account.id, p_days: 30 }),
    supabase
      .from("usage_events")
      .select("model_slug, input_tokens, output_tokens, billed_micro_usd, status_code, latency_ms, created_at")
      .eq("account_id", account.id)
      .eq("product", "ai")
      .order("created_at", { ascending: false })
      .limit(8),
    supabase
      .from("api_keys")
      .select("id", { count: "exact", head: true })
      .eq("account_id", account.id)
      .contains("scopes", ["ai"])
      .eq("status", "active"),
  ]);

  const rows = (summary ?? []) as Array<{
    requests: number;
    input_tokens: number;
    output_tokens: number;
    billed_micro_usd: number;
    errors: number;
  }>;

  const totals = rows.reduce(
    (acc, r) => ({
      requests: acc.requests + Number(r.requests),
      tokens: acc.tokens + Number(r.input_tokens) + Number(r.output_tokens),
      spend: acc.spend + Number(r.billed_micro_usd),
      errors: acc.errors + Number(r.errors),
    }),
    { requests: 0, tokens: 0, spend: 0, errors: 0 },
  );

  const hasTraffic = Boolean(recent?.length);

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold">Overview</h1>
        <p className="pt-1 text-sm text-muted">Account totals across AI and Mail · Last 30 days</p>
      </div>

      <div className="grid gap-4 sm:grid-cols-4">
        <Stat label="Credit balance" value={formatUsd(account.balance_micro_usd, 4)} />
        <Stat label="Requests" value={totals.requests.toLocaleString()} />
        <Stat label="Tokens" value={totals.tokens.toLocaleString()} />
        <Stat label="Spend" value={formatUsd(totals.spend, 4)} />
      </div>

      {!hasTraffic && (
        <div className="card border-accent/40 bg-accent/5">
          <h2 className="pb-2 font-medium">Make your first request</h2>
          <p className="pb-4 text-sm text-muted">
            {keyCount ? "You have an API key ready." : "Create an API key, then"} point any
            OpenAI client at our base URL. Or try the playground — no code needed.
          </p>
          <div className="flex flex-wrap gap-2">
            <Link href="/dashboard/playground" className="btn-primary">Open playground</Link>
            <Link href="/dashboard/keys" className="btn-secondary">
              {keyCount ? "Manage keys" : "Create an API key"}
            </Link>
          </div>
        </div>
      )}

      {hasTraffic && (
        <section>
          <h2 className="pb-3 text-sm font-medium text-muted">Recent AI requests</h2>
          <div className="overflow-hidden rounded-xl border border-border">
            <table className="w-full text-sm">
              <thead className="bg-zinc-900/60 text-left text-xs uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Model</th>
                  <th className="px-4 py-2.5 text-right font-medium">Tokens</th>
                  <th className="px-4 py-2.5 text-right font-medium">Latency</th>
                  <th className="px-4 py-2.5 text-right font-medium">Cost</th>
                  <th className="px-4 py-2.5 text-right font-medium">When</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {(recent ?? []).map((r, i) => (
                  <tr key={i}>
                    <td className="px-4 py-2.5">
                      <code className="text-xs">{r.model_slug}</code>
                      {r.status_code >= 400 && (
                        <span className="ml-2 text-xs text-red-400">{r.status_code}</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs text-muted">
                      {r.input_tokens}/{r.output_tokens}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs text-muted">
                      {r.latency_ms}ms
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs">
                      {formatUsd(r.billed_micro_usd, 5)}
                    </td>
                    <td className="px-4 py-2.5 text-right text-xs text-muted">
                      {new Date(r.created_at).toLocaleTimeString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Link href="/dashboard/usage" className="inline-block pt-3 text-xs text-muted underline hover:text-zinc-100">
            Full usage history
          </Link>
        </section>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="card">
      <div className="text-xs uppercase tracking-wide text-muted">{label}</div>
      <div className="pt-1.5 font-mono text-xl">{value}</div>
    </div>
  );
}
