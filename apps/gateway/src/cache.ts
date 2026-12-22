import type { Env } from "./env.js";

/**
 * Exact-match response cache.
 *
 * Opt-in via `"cache": true` on the request. Keyed by a hash of the model plus
 * the fully-translated Bedrock request body, so any change to messages, system
 * prompt, temperature or max tokens produces a different key.
 *
 * This is a genuine differentiator rather than a micro-optimisation: repeated
 * identical prompts are extremely common in RAG pipelines, evals and CI, and a
 * hit returns in single-digit milliseconds at zero token cost. We pass the
 * entire saving to the customer, which is cheap for us (a cache hit never
 * touches Bedrock) and very visible to them.
 *
 * Only exact matches are served. Semantic/embedding-based caching would return
 * answers to questions the user did not ask, which is not an acceptable default.
 */

const CACHE_TTL = 3600; // 1 hour
const CACHE_PREFIX = "resp:";

export async function cacheKeyFor(modelSlug: string, body: unknown): Promise<string> {
  const payload = `${modelSlug}:${JSON.stringify(body)}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
  const hex = [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return CACHE_PREFIX + hex;
}

export async function readCache<T = unknown>(env: Env, key: string): Promise<T | null> {
  try {
    return await env.CACHE.get<T>(key, "json");
  } catch {
    // A cache failure must never fail the request.
    return null;
  }
}

export async function writeCache(env: Env, key: string, value: unknown): Promise<void> {
  try {
    await env.CACHE.put(key, JSON.stringify(value), { expirationTtl: CACHE_TTL });
  } catch {
    /* best effort */
  }
}
