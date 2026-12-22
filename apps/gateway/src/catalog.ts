import { MODELS, type Capability, type Modality, type TaskTag } from "@serve/shared";
import { Db, type ModelPricingRow } from "./db.js";
import type { Env } from "./env.js";

/**
 * Public model catalog, used for `GET /v1/models`, the recommender and
 * resolving caller-supplied `fallbacks`.
 *
 * Prices come from the `model_pricing` VIEW, which applies markup inside the
 * database. The worker never sees the markup multiplier and never multiplies
 * anything — it just displays what the database computed.
 *
 * Cached in KV for 5 minutes, then Postgres, then the compiled-in catalog as a
 * last resort. That final fallback matters: if Supabase is unreachable we can
 * still answer `GET /v1/models` instead of failing.
 */

const CATALOG_CACHE_KEY = "catalog:v2";
const CATALOG_TTL = 300;

/** Catalog entry with retail (markup-inclusive) prices. */
export interface CatalogEntry {
  slug: string;
  displayName: string;
  provider: string;
  api: "converse" | "invoke";
  modality: Modality;
  capabilities: string[];
  contextWindow: number;
  maxOutputTokens: number;
  tasks: string[];
  description: string;
  /** Retail USD per 1M tokens — markup already applied by the database. */
  inputPer1M: number;
  outputPer1M: number;
  cacheReadPer1M: number | null;
  intelligence: number;
  speed: number;
  /** Whether Bedrock accepts a cachePoint for this model. */
  supportsPromptCache: boolean;
}

const num = (v: string | number | null | undefined): number | null =>
  v === null || v === undefined ? null : Number(v);

function rowToEntry(row: ModelPricingRow): CatalogEntry {
  return {
    slug: row.slug,
    displayName: row.display_name,
    provider: row.provider,
    api: row.api,
    modality: row.modality,
    capabilities: row.capabilities,
    contextWindow: row.context_window,
    maxOutputTokens: row.max_output_tokens,
    tasks: row.tasks,
    description: row.description,
    inputPer1M: Number(row.input_per_1m),
    outputPer1M: Number(row.output_per_1m),
    cacheReadPer1M: num(row.cache_read_per_1m),
    intelligence: row.intelligence,
    speed: row.speed,
    supportsPromptCache: row.supports_prompt_cache ?? false,
  };
}

/**
 * Last-resort catalog built from the bundled constants. Prices here are RAW AWS
 * cost with no markup, so they understate retail. Only reachable when Supabase
 * is unavailable, and flagged in the response so it is never mistaken for
 * authoritative pricing.
 */
function bundledFallback(): CatalogEntry[] {
  return MODELS.map((m) => ({
    slug: m.slug,
    displayName: m.displayName,
    provider: m.provider,
    api: m.api,
    modality: m.modality,
    capabilities: m.capabilities as string[],
    contextWindow: m.contextWindow,
    maxOutputTokens: m.maxOutputTokens,
    tasks: m.tasks as string[],
    description: m.description,
    inputPer1M: m.inputPer1M,
    outputPer1M: m.outputPer1M,
    cacheReadPer1M: m.cacheReadPer1M ?? null,
    intelligence: m.intelligence,
    speed: m.speed,
    supportsPromptCache: m.supportsPromptCache ?? false,
  }));
}

export interface Catalog {
  entries: CatalogEntry[];
  /** True when serving bundled data because the database was unreachable. */
  degraded: boolean;
}

export async function loadCatalog(env: Env): Promise<Catalog> {
  const cached = await env.CACHE.get<CatalogEntry[]>(CATALOG_CACHE_KEY, "json");
  if (cached && cached.length > 0) return { entries: cached, degraded: false };

  try {
    const rows = await new Db(env).select<ModelPricingRow>(
      "model_pricing",
      "select=*&order=slug.asc",
    );
    if (rows.length > 0) {
      const entries = rows.map(rowToEntry);
      await env.CACHE.put(CATALOG_CACHE_KEY, JSON.stringify(entries), {
        expirationTtl: CATALOG_TTL,
      });
      return { entries, degraded: false };
    }
  } catch {
    // Fall through rather than failing the request.
  }

  return { entries: bundledFallback(), degraded: true };
}

/**
 * Resolves a slug for fallback routing. Tolerates a raw Bedrock id or a
 * `vendor/model` prefix, which some clients prepend.
 */
export async function findEntry(env: Env, input: string): Promise<CatalogEntry | undefined> {
  const { entries } = await loadCatalog(env);
  const tail = input.split("/").pop() ?? input;
  return entries.find((m) => m.slug === input) ?? entries.find((m) => m.slug === tail);
}

/** Bedrock id for a slug. Needed when routing to a fallback model. */
export async function bedrockIdFor(env: Env, slug: string): Promise<string | undefined> {
  const bundled = MODELS.find((m) => m.slug === slug);
  if (bundled) return bundled.bedrockId;

  try {
    const rows = await new Db(env).select<{ bedrock_id: string }>(
      "models",
      `select=bedrock_id&slug=eq.${encodeURIComponent(slug)}&enabled=eq.true`,
    );
    return rows[0]?.bedrock_id;
  } catch {
    return undefined;
  }
}

export type { Capability, TaskTag };
