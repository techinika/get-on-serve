import Link from "next/link";
import { formatUsd } from "@serve/shared";
import { createClient, getAccount } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * Request inspector.
 *
 * Every request was already being logged to `usage_events` with a `request_id`,
 * but there was no way to look at it. When a developer reports "my call failed
 * at 2am", the useful answer is the exact row — model, tokens, latency, status,
 * error code — not a aggregate chart.
 *
 * Filtering happens in Postgres rather than in the browser: an account with
 * real traffic has far more rows than it is reasonable to ship to the client.
 */

interface Search {
  workspace?: string;
  model?: string;
  status?: string;
  q?: string;
}

export default async function RequestsPage({
  searchParams,
}: {
  searchParams: Promise<Search>;
}) {
  const params = await searchParams;
  const mail = params.workspace === "mail";
  const account = (await getAccount())!;
  const supabase = await createClient();

  let query = supabase
    .from("usage_events")
    .select(
      "id, request_id, model_slug, endpoint, input_tokens, output_tokens, cache_read_tokens, billed_micro_usd, message_count, recipient_count, payload_bytes, latency_ms, ttft_ms, status_code, error_code, streamed, cache_hit, created_at",
    )
    .eq("account_id", account.id)
    .eq("product", mail ? "mail" : "ai")
    .order("created_at", { ascending: false })
    .limit(100);

  if (!mail && params.model) query = query.eq("model_slug", params.model);
  if (params.status === "errors") query = query.gte("status_code", 400);
  if (params.status === "ok") query = query.lt("status_code", 400);
  if (params.q) query = query.ilike("request_id", `%${params.q}%`);

  const { data: events } = await query;

  // Distinct models for the filter control, taken from what this account has
  // actually used rather than the whole catalog.
  const { data: usedModels } = mail ? { data: [] } : await supabase
    .from("usage_events")
    .select("model_slug")
    .eq("account_id", account.id)
    .eq("product", "ai")
    .limit(500);
  const models = [...new Set((usedModels ?? []).map((r) => r.model_slug))].sort();

  const chip = (label: string, status?: string) => (
    <Link
      href={{ pathname: "/dashboard/requests", query: { ...params, status: status ?? "" } }}
      className={`badge ${(params.status || undefined) === status ? "border-accent text-accent" : "hover:border-zinc-600"}`}
    >
      {label}
    </Link>
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Requests</h1>
        <p className="pt-1 text-sm text-muted">
          The last 100 matching requests. Quote a request id to support and we can
          trace it end to end.
        </p>
      </div>

      <form className="flex flex-wrap items-end gap-3" action="/dashboard/requests">
        {mail && <input type="hidden" name="workspace" value="mail" />}
        {params.status && <input type="hidden" name="status" value={params.status} />}
        <div className="min-w-[220px] flex-1">
          <label htmlFor="q" className="label">Request id</label>
          <input
            id="q"
            name="q"
            className="input font-mono text-xs"
            placeholder="partial id…"
            defaultValue={params.q ?? ""}
          />
        </div>
        {!mail && <div>
          <label htmlFor="model" className="label">Model</label>
          <select id="model" name="model" className="input" defaultValue={params.model ?? ""}>
            <option value="">All models</option>
            {models.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
        </div>}
        <button type="submit" className="btn-secondary">Filter</button>
      </form>

      <div className="flex flex-wrap gap-2">
        {chip("All")}
        {chip("Errors only", "errors")}
        {chip("Successful", "ok")}
      </div>

      {(events ?? []).length === 0 ? (
        <p className="text-sm text-muted">No requests match.</p>
      ) : (
        <div className="space-y-2">
          {(events ?? []).map((e) => {
            const failed = e.status_code >= 400;
            return (
              <details key={e.id} className="card group">
                <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-3 list-none">
                  <div className="flex items-center gap-3">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        failed ? "bg-red-500" : e.cache_hit ? "bg-emerald-500" : "bg-zinc-600"
                      }`}
                    />
                    <div>
                        <code className="text-xs">{mail ? (e.endpoint === "smtp.send" ? "SMTP" : "REST API") : e.model_slug}</code>
                      <div className="pt-0.5 text-xs text-muted">
                        {new Date(e.created_at).toLocaleString()} · {e.endpoint}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-4 font-mono text-xs">
                    <span className="text-muted">
                      {mail ? `${e.recipient_count ?? 0} recipients` : `${e.input_tokens}/${e.output_tokens}`}
                    </span>
                    <span className="text-muted">{e.latency_ms}ms</span>
                    <span>{formatUsd(e.billed_micro_usd, 6)}</span>
                    <span className={failed ? "text-red-400" : "text-emerald-400"}>
                      {e.status_code}
                    </span>
                  </div>
                </summary>

                <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 border-t border-border pt-4 text-xs sm:grid-cols-4">
                  <Field label="Request ID" value={e.request_id ?? "—"} mono wide />
                  <Field label="Total latency" value={`${e.latency_ms}ms`} mono />
                  {mail ? <>
                  <Field label="Messages" value={String(e.message_count ?? 0)} mono />
                  <Field label="Recipients" value={String(e.recipient_count ?? 0)} mono />
                  <Field label="Payload" value={`${e.payload_bytes ?? 0} bytes`} mono />
                  </> : <>
                  <Field label="Input tokens" value={String(e.input_tokens)} mono />
                  <Field label="Output tokens" value={String(e.output_tokens)} mono />
                  <Field label="Cached tokens" value={String(e.cache_read_tokens)} mono />
                  <Field label="Time to first token" value={e.ttft_ms ? `${e.ttft_ms}ms` : "—"} mono />
                  <Field label="Streamed" value={e.streamed ? "yes" : "no"} />
                  <Field label="Served from cache" value={e.cache_hit ? "yes" : "no"} />
                  </>}
                  <Field label="Billed" value={formatUsd(e.billed_micro_usd, 6)} mono />
                  {e.error_code && <Field label="Error" value={e.error_code} mono wide />}
                </dl>
              </details>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Field({
  label,
  value,
  mono,
  wide,
}: {
  label: string;
  value: string;
  mono?: boolean;
  wide?: boolean;
}) {
  return (
    <div className={wide ? "col-span-2" : ""}>
      <dt className="text-muted">{label}</dt>
      <dd className={`break-anywhere pt-0.5 ${mono ? "font-mono" : ""}`}>{value}</dd>
    </div>
  );
}
