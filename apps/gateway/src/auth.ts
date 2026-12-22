import { Db, type AuthorizeResult, type AuthorizedRow, type ResolvedModel } from "./db.js";
import type { Env } from "./env.js";
import { ApiError, errors } from "./errors.js";
import { formatUsd } from "@serve/shared";

/**
 * API key issuance and request authorisation.
 *
 * Keys are never stored in plaintext — we keep a SHA-256 hash, and the raw key
 * is shown once at creation. A database compromise therefore yields no usable
 * credentials.
 *
 * AUTHORISATION IS NOT CACHED. An earlier version cached the authenticated key
 * (including its balance) in KV for 60 seconds to save a round trip. That was
 * wrong for money: it meant solvency was evaluated against data up to a minute
 * stale, so a drained account could keep spending and a revoked key kept
 * working. Every request now authorises against live database state in one
 * round trip (~10-30ms), which is negligible against an inference call taking
 * 500ms-30s.
 */

const KEY_PREFIX = "sk_live_";
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** Generates a key and its hash. Only the server ever sees `key`. */
export async function generateApiKey(): Promise<{
  key: string;
  hash: string;
  prefix: string;
  last4: string;
}> {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);

  // 62 does not divide 256 evenly so there is a slight modulo bias, but with 32
  // bytes of entropy the key space is still ~190 bits.
  let body = "";
  for (const b of bytes) body += ALPHABET[b % ALPHABET.length];

  const key = KEY_PREFIX + body;
  return {
    key,
    hash: await sha256Hex(key),
    prefix: key.slice(0, KEY_PREFIX.length + 4),
    last4: key.slice(-4),
  };
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Extracts the bearer token, also accepting the `x-api-key` convention. */
export function extractKey(req: Request): string | null {
  const auth = req.headers.get("authorization");
  if (auth) {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (match) return match[1]!.trim();
  }
  return req.headers.get("x-api-key");
}

export interface AuthContext extends AuthorizedRow {
  /** Resolved model, present whenever a model slug was supplied. */
  model: ResolvedModel | null;
}

export interface AuthorizeInput {
  smtp?: boolean;
  /** Customer API key, for the public API path. */
  rawKey?: string | null;
  /** Account id, for the session-authenticated dashboard path. */
  accountId?: string | null;
  /** Internal shared secret, required when `accountId` is used. */
  internalSecret?: string | null;
  /** Catalog slug the caller wants. Omit for endpoints with no model. */
  modelSlug?: string;
  /** Requested output ceiling, used for pessimistic pre-authorisation. */
  maxOutputTokens?: number;
  /** Rough input size, used for pessimistic pre-authorisation. */
  estInputTokens?: number;
  /** Product being requested. Gated against the key scope and account flags. */
  product?: "ai" | "mail";
}

/**
 * Single pre-flight call: authenticate, enforce the model allowlist and spend
 * cap, resolve the Bedrock model id, and confirm the account can pay.
 *
 * All of that happens inside one Postgres function so the checks are
 * consistent with each other and with the balance they are checked against.
 */
export async function authorize(env: Env, input: AuthorizeInput): Promise<AuthContext> {
  let keyHash: string | null = null;
  let accountId: string | null = null;

  if (input.accountId) {
    // Trusted-service path for the dashboard playground. The Next.js app has
    // already verified the Supabase session; the shared secret proves the call
    // came from the app and not from the public internet.
    if (!env.INTERNAL_SECRET || input.internalSecret !== env.INTERNAL_SECRET) {
      throw errors.badKey();
    }
    if (!/^[0-9a-f-]{36}$/i.test(input.accountId)) {
      throw errors.badRequest("Invalid account id", "x-account-id");
    }
    accountId = input.accountId;
  } else {
    const raw = input.rawKey;
    if (!raw) throw errors.noKey();
    // Cheap shape check before spending a database round trip on it.
    if (input.smtp ? !/^smtp-[a-f0-9]{24}:[a-f0-9]{64}$/.test(raw) : !raw.startsWith(KEY_PREFIX)) throw errors.badKey();
    keyHash = await sha256Hex(raw);
  }

  const result = await new Db(env).rpc<AuthorizeResult>("gw_authorize_request", {
    p_key_hash: keyHash,
    p_model_slug: input.modelSlug ?? null,
    p_max_output_tokens: input.maxOutputTokens ?? 0,
    p_est_input_tokens: input.estInputTokens ?? 0,
    p_account_id: accountId,
    p_product: input.product ?? "ai",
  });

  if (!result || result.ok !== true) {
    throw denialToError(result, input.modelSlug);
  }

  return result;
}

/** Maps the database's denial reason onto the OpenAI error vocabulary. */
function denialToError(result: AuthorizeResult | null, modelSlug?: string): ApiError {
  const reason = result && result.ok === false ? result.reason : "invalid_key";
  const product = (result && result.ok === false ? result.product : undefined) ?? "ai";

  switch (reason) {
    case "account_suspended":
      return errors.suspended();
    case "product_not_enabled":
      return errors.productNotEnabled(product);
    case "product_not_in_scope":
      return errors.productNotInScope(product);
    case "model_not_allowed":
      return errors.modelNotAllowed(modelSlug ?? "unknown");
    case "model_not_found":
      return errors.modelNotFound(modelSlug ?? "unknown");
    case "spend_cap_reached":
      return errors.spendCap();
    case "insufficient_credit": {
      const balance =
        result && result.ok === false ? (result.balance_micro_usd ?? 0) : 0;
      return errors.insufficientCredit(formatUsd(balance));
    }
    default:
      return errors.badKey();
  }
}

/**
 * Enforces a key's model allowlist in the worker.
 *
 * The database already enforces this for the primary model. This covers
 * caller-supplied `fallbacks`, which are resolved from the catalog cache rather
 * than through a second authorisation round trip.
 */
export function isModelAllowed(auth: AuthContext, slug: string): boolean {
  return auth.allowed_models.length === 0 || auth.allowed_models.includes(slug);
}

/** Rough token estimate for pre-authorisation only. Never used for billing. */
export function estimateInputTokens(messages: unknown): number {
  try {
    return Math.ceil(JSON.stringify(messages ?? "").length / 3.6);
  } catch {
    return 0;
  }
}
