import type { Env } from "./env.js";
import { errors } from "./errors.js";

/**
 * Per-key rate limiting, in two dimensions.
 *
 * REQUESTS per minute bounds abuse and runaway loops. TOKENS per minute bounds
 * capacity consumption, and is the one that actually matters for fairness:
 * Bedrock quotas are enforced in tokens, so a key making only a handful of
 * 200K-context requests can exhaust account-wide capacity while sitting well
 * inside any RPM limit. Everyone else then sees unexplained 429s.
 *
 * Both counters are fixed 60-second windows in KV. KV is eventually consistent,
 * so a client spread across several colos can overshoot briefly — acceptable,
 * because the real spend ceiling is the prepaid balance, not this. The purpose
 * here is protecting shared Bedrock capacity, not precise accounting.
 */

const WINDOW_MS = 60_000;

/** Requests-per-minute check. Runs before the upstream call. */
export async function enforceRateLimit(
  env: Env,
  keyId: string,
  rpmLimit: number,
): Promise<void> {
  if (env.RATE_LIMITER) {
    const { success } = await env.RATE_LIMITER.limit({ key: keyId });
    if (!success) throw errors.rateLimited(60);
    return;
  }

  const window = Math.floor(Date.now() / WINDOW_MS);
  const counterKey = `rl:${keyId}:${window}`;

  const current = Number((await env.CACHE.get(counterKey)) ?? "0");
  if (current >= rpmLimit) throw errors.rateLimited(secondsLeftInWindow());

  await env.CACHE.put(counterKey, String(current + 1), { expirationTtl: 120 });
}

/**
 * Tokens-per-minute check.
 *
 * Checked BEFORE the request using tokens already consumed this window, since
 * the cost of the current request is unknowable until it completes. A key that
 * is already over budget is refused; one that is under proceeds and may
 * overshoot by a single request. That is the right trade — the alternative is
 * refusing requests based on a guess at their size.
 */
export async function enforceTokenLimit(
  env: Env,
  keyId: string,
  tpmLimit: number,
): Promise<void> {
  if (tpmLimit <= 0) return;

  const window = Math.floor(Date.now() / WINDOW_MS);
  const used = Number((await env.CACHE.get(`tpm:${keyId}:${window}`)) ?? "0");

  if (used >= tpmLimit) {
    throw errors.tokenRateLimited(secondsLeftInWindow(), used, tpmLimit);
  }
}

/**
 * Records tokens against the current window. Called from the metering path
 * after the response is delivered, so it never adds latency.
 */
export async function recordTokenUsage(
  env: Env,
  keyId: string,
  tokens: number,
): Promise<void> {
  if (tokens <= 0) return;

  const window = Math.floor(Date.now() / WINDOW_MS);
  const counterKey = `tpm:${keyId}:${window}`;

  try {
    const used = Number((await env.CACHE.get(counterKey)) ?? "0");
    await env.CACHE.put(counterKey, String(used + tokens), { expirationTtl: 120 });
  } catch {
    // A failed counter write must never surface to the customer; worst case the
    // window under-counts and one extra request slips through.
  }
}

const secondsLeftInWindow = (): number =>
  Math.max(1, 60 - Math.floor((Date.now() % WINDOW_MS) / 1000));
