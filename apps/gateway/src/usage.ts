import { Db } from "./db.js";
import { recordTokenUsage } from "./ratelimit.js";
import type { Ctx } from "./env.js";
import type { AuthContext } from "./auth.js";
import type { TokenUsage } from "@serve/shared";

/**
 * Usage metering.
 *
 * The worker reports only what it OBSERVED — model, token counts, latency,
 * status. It does not compute cost. `gw_record_usage` looks up the rate card,
 * applies markup and the minimum charge, debits the balance and writes the
 * ledger entry, all in one transaction.
 *
 * That split is deliberate. When the worker computed the charge, the database
 * had no way to validate it: a bad deploy would silently mis-bill every
 * request and the ledger would faithfully record the wrong number. Now the
 * database is the only thing that can decide what something costs.
 *
 * Metering runs after the response is delivered, via `ctx.waitUntil`, so it
 * never adds latency. Token counts only exist once generation finishes anyway.
 */

export interface MeterInput {
  auth: AuthContext;
  /** Model slug for `ai`; mail_rates key for `mail`. */
  modelSlug: string;
  provider?: string;
  product?: "ai" | "mail";
  endpoint: string;
  usage: TokenUsage;
  /** Mail dimensions. Ignored for `ai`. */
  messageCount?: number;
  payloadBytes?: number;
  recipientCount?: number;
  latencyMs: number;
  ttftMs?: number;
  statusCode: number;
  errorCode?: string;
  streamed: boolean;
  cacheHit: boolean;
}

export function record(ctx: Ctx, input: MeterInput): void {
  ctx.exec.waitUntil(persist(ctx, input));

  // Feed the tokens-per-minute window. Done post-response so it costs the
  // customer nothing, which does mean the current request is not counted
  // against itself — intentional, since its size is unknown until it finishes.
  const total =
    input.usage.inputTokens +
    input.usage.outputTokens +
    (input.usage.cacheReadTokens ?? 0);
  ctx.exec.waitUntil(
    recordTokenUsage(ctx.env, input.auth.key_id ?? input.auth.account_id, total),
  );

  if (ctx.env.ANALYTICS) {
    // Analytics Engine absorbs high-cardinality telemetry far more cheaply than
    // Postgres, so dashboards can query it without touching billing tables.
    ctx.env.ANALYTICS.writeDataPoint({
      blobs: [
        input.modelSlug,
        input.endpoint,
        input.auth.account_id,
        input.errorCode ?? "",
        input.provider ?? input.product ?? "ai",
      ],
      doubles: [
        input.usage.inputTokens,
        input.usage.outputTokens,
        input.latencyMs,
        input.ttftMs ?? 0,
        input.statusCode,
        input.cacheHit ? 1 : 0,
      ],
      indexes: [input.auth.account_id],
    });
  }
}

async function persist(ctx: Ctx, input: MeterInput): Promise<void> {
  try {
    await new Db(ctx.env).rpc("gw_record_usage", {
      p_account_id: input.auth.account_id,
      p_api_key_id: input.auth.key_id,
      p_model_slug: input.modelSlug,
      p_endpoint: input.endpoint,
      p_input_tokens: input.usage.inputTokens,
      p_output_tokens: input.usage.outputTokens,
      p_cache_read_tokens: input.usage.cacheReadTokens ?? 0,
      p_cache_write_tokens: input.usage.cacheWriteTokens ?? 0,
      p_latency_ms: input.latencyMs,
      p_ttft_ms: input.ttftMs ?? null,
      p_status_code: input.statusCode,
      p_error_code: input.errorCode ?? null,
      p_streamed: input.streamed,
      p_cache_hit: input.cacheHit,
      p_request_id: ctx.requestId,
      p_product: input.product ?? "ai",
      p_message_count: input.messageCount ?? null,
      p_payload_bytes: input.payloadBytes ?? null,
      p_recipient_count: input.recipientCount ?? null,
    });
  } catch (err) {
    /*
     * Never throw from waitUntil — the customer already has their response.
     *
     * KNOWN GAP: if Supabase is unreachable this request goes unbilled. A
     * Supabase-hosted queue cannot fix that, because Supabase is the thing that
     * is down. Closing it properly needs a Cloudflare Queue or a KV spool
     * drained by the reconciliation cron. Logged with the request id so the
     * loss is at least measurable.
     */
    console.error("METERING_FAILED", {
      requestId: ctx.requestId,
      account: input.auth.account_id,
      model: input.modelSlug,
      inputTokens: input.usage.inputTokens,
      outputTokens: input.usage.outputTokens,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
