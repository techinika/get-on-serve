import type { Env } from "./env.js";

/**
 * Minimal Supabase client over PostgREST.
 *
 * The official `@supabase/supabase-js` works on Workers but pulls in a lot for
 * what amounts to three RPC calls and one table read. Hand-rolled fetch keeps
 * the bundle small and cold starts fast, which matters when this sits in front
 * of every API request.
 */
export class Db {
  private readonly base: string;
  private readonly headers: Record<string, string>;

  constructor(env: Env) {
    this.base = env.SUPABASE_URL.replace(/\/+$/, "");
    this.headers = {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      "content-type": "application/json",
    };
  }

  async rpc<T = unknown>(fn: string, args: Record<string, unknown>): Promise<T> {
    const res = await fetch(`${this.base}/rest/v1/rpc/${fn}`, {
      method: "POST",
      headers: this.headers,
      body: JSON.stringify(args),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`Supabase RPC ${fn} failed (${res.status}): ${detail}`);
    }
    return (await res.json()) as T;
  }

  async select<T = unknown>(table: string, query: string): Promise<T[]> {
    const res = await fetch(`${this.base}/rest/v1/${table}?${query}`, {
      headers: this.headers,
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`Supabase select ${table} failed (${res.status}): ${detail}`);
    }
    return (await res.json()) as T[];
  }
}

// ----------------------------------------------------------- row interfaces

/**
 * Model as resolved by `gw_authorize_request`. Carries exactly what the worker
 * needs to build and sign the Bedrock call — notably NOT prices, because the
 * worker no longer computes cost.
 */
export interface ResolvedModel {
  slug: string;
  bedrock_id: string;
  provider: string;
  api: "converse" | "invoke";
  modality: "text" | "image" | "embedding";
  capabilities: string[];
  context_window: number;
  max_output_tokens: number;
  /** Whether Bedrock accepts a cachePoint for this model. */
  supports_prompt_cache: boolean;
}

/** Successful result of `gw_authorize_request`. */
export interface AuthorizedRow {
  ok: true;
  /** Null for session-authenticated dashboard traffic, which has no key row. */
  key_id: string | null;
  account_id: string;
  rpm_limit: number;
  balance_micro_usd: number;
  spend_cap_micro_usd: number | null;
  spent_micro_usd: number;
  allowed_models: string[];
  estimated_max_micro_usd: number;
  /** Tokens per minute. Bedrock quotas are token-based, not request-based. */
  tpm_limit: number;
  /** Account-level opt-in for Bedrock prompt caching. */
  prompt_cache: boolean;
  /** Platform guardrail, or null for BYO-key traffic. */
  guardrail: { id: string; version: string } | null;
  model: ResolvedModel | null;
  /** Which product this authorisation is for. */
  product: "ai" | "mail";
  /** Verified sending identities. Mail product only. */
  sender_identities: string[];
  byo_access_key_id: string | null;
  byo_secret_key: string | null;
  byo_region: string | null;
}

export interface DeniedRow {
  ok: false;
  product?: string;
  reason:
    | "invalid_key"
    | "account_suspended"
    | "product_not_enabled"
    | "product_not_in_scope"
    | "model_not_allowed"
    | "model_not_found"
    | "spend_cap_reached"
    | "insufficient_credit";
  balance_micro_usd?: number;
}

export type AuthorizeResult = AuthorizedRow | DeniedRow;

/** Row from the `models` table, used only for the public catalog listing. */
export interface ModelRow {
  slug: string;
  bedrock_id: string;
  display_name: string;
  provider: string;
  api: "converse" | "invoke";
  modality: "text" | "image" | "embedding";
  capabilities: string[];
  context_window: number;
  max_output_tokens: number;
  input_per_1m: string | number;
  output_per_1m: string | number;
  cache_read_per_1m: string | number | null;
  cache_write_per_1m: string | number | null;
  intelligence: number;
  speed: number;
  tasks: string[];
  description: string;
  enabled: boolean;
}

/**
 * Row from the `model_pricing` view: retail prices with markup already applied
 * by the database. The worker never sees or applies the markup itself.
 */
export interface ModelPricingRow {
  slug: string;
  display_name: string;
  provider: string;
  api: "converse" | "invoke";
  modality: "text" | "image" | "embedding";
  capabilities: string[];
  context_window: number;
  max_output_tokens: number;
  tasks: string[];
  description: string;
  input_per_1m: string | number;
  output_per_1m: string | number;
  cache_read_per_1m: string | number | null;
  cache_write_per_1m: string | number | null;
  intelligence: number;
  speed: number;
  requires_inference_profile?: boolean;
  supports_prompt_cache?: boolean;
}
