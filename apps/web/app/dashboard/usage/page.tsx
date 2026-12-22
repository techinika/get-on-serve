import { formatUsd } from "@serve/shared";
import { createClient, getAccount } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface SummaryRow {
  day: string;
  requests: number;
  input_tokens: number;
  output_tokens: number;
  billed_micro_usd: number;
  errors: number;
}

export default async function UsagePage({ searchParams }: { searchParams: Promise<{ workspace?: string }> }) {
  const mail = (await searchParams).workspace === "mail";
  const account = (await getAccount())!;
  const supabase = await createClient();

  const [{ data: summary }, { data: events }] = await Promise.all([
    supabase.rpc("usage_summary", { p_account_id: account.id, p_days: 30 }),
    supabase
      .from("usage_events")
      .select(
        "model_slug, endpoint, input_tokens, output_tokens, billed_micro_usd, latency_ms, ttft_ms, status_code, error_code, streamed, cache_hit, created_at, recipient_count, message_count, payload_bytes",
      )
      .eq("account_id", account.id)
      .eq("product", mail ? "mail" : "ai")
      .order("created_at", { ascending: false })
      .limit(100),
  ]);

  const rows = (summary ?? []) as SummaryRow[];
  const peak = Math.max(1, ...rows.map((r) => Number(r.billed_micro_usd)));

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold">Usage</h1>
        <p className="pt-1 text-sm text-muted">Shared spend across AI and Mail · Last 30 days</p>
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-muted">No usage recorded yet.</p>
      ) : (
        <>
          {/* Bar chart rendered with plain divs — a charting library would add
              ~50KB to render 30 rectangles. */}
          <div className="card">
            <div className="flex h-40 items-end gap-1">
              {rows.map((r) => {
                const height = (Number(r.billed_micro_usd) / peak) * 100;
                return (
                  <div
                    key={r.day}
                    className="group relative flex-1 rounded-t bg-accent/70 transition-colors hover:bg-accent"
                    style={{ height: `${Math.max(height, 1.5)}%` }}
                    title={`${r.day}: ${formatUsd(Number(r.billed_micro_usd), 4)} · ${r.requests} requests`}
                  />
                );
              })}
            </div>
            <div className="flex justify-between pt-2 text-xs text-muted">
              <span>{rows[0]?.day}</span>
              <span>{rows[rows.length - 1]?.day}</span>
            </div>
          </div>

          <section>
            <h2 className="pb-3 text-sm font-medium text-muted">{mail ? "Mail" : "AI"} requests (last 100)</h2>
            <div className="overflow-x-auto rounded-xl border border-border">
              <table className="w-full text-sm">
                <thead className="bg-zinc-900/60 text-left text-xs uppercase tracking-wide text-muted">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Time</th>
                    <th className="px-4 py-2.5 font-medium">{mail ? "Type" : "Model"}</th>
                    {(mail ? ["Messages", "Recipients", "Bytes"] : ["In", "Out", "TTFT"]).map(label =>
                      <th key={label} className="px-4 py-2.5 text-right font-medium">{label}</th>)}
                    <th className="px-4 py-2.5 text-right font-medium">Total</th>
                    <th className="px-4 py-2.5 text-right font-medium">Cost</th>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {(events ?? []).map((e, i) => (
                    <tr key={i}>
                      <td className="whitespace-nowrap px-4 py-2 text-xs text-muted">
                        {new Date(e.created_at).toLocaleString()}
                      </td>
                      <td className="px-4 py-2">
                        <code className="text-xs">{mail ? (e.endpoint === "smtp.send" ? "SMTP" : "REST API") : e.model_slug}</code>
                        {e.cache_hit && <span className="badge ml-1.5 text-emerald-400">cached</span>}
                        {e.streamed && <span className="badge ml-1.5">stream</span>}
                      </td>
                      <td className="px-4 py-2 text-right font-mono text-xs">{mail ? e.message_count : e.input_tokens}</td>
                      <td className="px-4 py-2 text-right font-mono text-xs">{mail ? e.recipient_count : e.output_tokens}</td>
                      <td className="px-4 py-2 text-right font-mono text-xs text-muted">
                        {mail ? e.payload_bytes : e.ttft_ms ? `${e.ttft_ms}ms` : "—"}
                      </td>
                      <td className="px-4 py-2 text-right font-mono text-xs text-muted">
                        {e.latency_ms}ms
                      </td>
                      <td className="px-4 py-2 text-right font-mono text-xs">
                        {formatUsd(e.billed_micro_usd, 6)}
                      </td>
                      <td className="px-4 py-2">
                        {e.status_code < 400 ? (
                          <span className="text-xs text-emerald-400">{e.status_code}</span>
                        ) : (
                          <span className="text-xs text-red-400" title={e.error_code ?? ""}>
                            {e.status_code} {e.error_code}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
