/**
 * Bindings declared in wrangler.toml, plus secrets set via `wrangler secret`.
 *
 * Note what is NOT here: markup and the minimum billable amount. Pricing policy
 * lives in the `pricing_config` table so it can be changed with an UPDATE and
 * applies consistently to every request. Keeping it in env vars meant two
 * sources of truth (worker config and database) that could silently disagree.
 */
export interface Env {
  // --- KV: public model catalog and the opt-in response cache ---
  // No longer caches authentication: balances must be read live.
  CACHE: KVNamespace;

  // --- Rate limiting (Cloudflare native binding) ---
  RATE_LIMITER?: { limit(opts: { key: string }): Promise<{ success: boolean }> };

  // --- Analytics Engine: high-cardinality request telemetry ---
  ANALYTICS?: AnalyticsEngineDataset;

  // --- Secrets ---
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  AWS_ACCESS_KEY_ID: string;
  AWS_SECRET_ACCESS_KEY: string;
  AWS_REGION: string;
  /** Shared secret allowing the Next.js app to call on a user's behalf. */
  INTERNAL_SECRET?: string;
  /**
   * SES configuration set. Without one, bounce and complaint events are not
   * published anywhere — and AWS pauses sending above 0.1% complaints, so
   * flying blind here risks the whole mail product.
   */
  SES_CONFIGURATION_SET?: string;
  SMTP_RELAY_SECRET?: string;

  // --- Vars ---
  ENVIRONMENT?: string;
}

/** Request-scoped context threaded through handlers. */
export interface Ctx {
  env: Env;
  /** Cloudflare's ExecutionContext, for post-response work like metering. */
  exec: ExecutionContext;
  requestId: string;
  startedAt: number;
}
