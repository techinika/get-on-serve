import type { Env } from "./env.js";
import { errors } from "./errors.js";

/**
 * Per-key rate limiting.
 *
 * Prefers Cloudflare's native rate limiting binding, which is enforced at the
 * edge with no storage round trip. Falls back to a KV counter when the binding
 * isn't configured (e.g. local `wrangler dev`).
 *
 * The KV fallback is deliberately approximate: KV is eventually consistent, so
 * a client hitting several colos at once can exceed the limit briefly. That is
 * an acceptable trade for abuse protection — the real spend ceiling is the
 * prepaid balance, not this.
 */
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

  // 60-second fixed window.
  const window = Math.floor(Date.now() / 60_000);
  const counterKey = `rl:${keyId}:${window}`;

  const current = Number((await env.CACHE.get(counterKey)) ?? "0");
  if (current >= rpmLimit) {
    const retryAfter = 60 - Math.floor((Date.now() % 60_000) / 1000);
    throw errors.rateLimited(retryAfter);
  }

  await env.CACHE.put(counterKey, String(current + 1), { expirationTtl: 120 });
}
