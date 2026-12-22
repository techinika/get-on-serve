import { createClient } from "@/lib/supabase/server";
import { MODELS } from "@serve/shared";

export async function getMailPricing() {
  const client = await createClient();
  const { data } = await client.from("mail_pricing")
    .select("price_per_1k, price_per_gb").eq("key", "transactional").maybeSingle();
  if (!data) return "Mail pricing is temporarily unavailable.";
  return `$${Number(data.price_per_1k)} per 1,000 recipients + $${Number(data.price_per_gb)} per GB of message content.`;
}

/**
 * Model pricing for the web app, read from the `model_pricing` VIEW.
 *
 * The view applies markup inside Postgres, so the Next.js app — like the worker
 * — never multiplies a price. Previously both read `PRICE_MARKUP` from env and
 * computed retail independently, which meant three places (worker, web, and the
 * eventual database) could disagree about what a model costs.
 *
 * The markup multiplier itself is never exposed: `model_pricing` does not
 * include that column, and `pricing_config` is service-role only.
 */

export interface PricedModel {
  slug: string;
  displayName: string;
  provider: string;
  modality: "text" | "image" | "embedding";
  capabilities: string[];
  contextWindow: number;
  maxOutputTokens: number;
  tasks: string[];
  description: string;
  /** Retail USD per 1M tokens, markup already applied. */
  inputPer1M: number;
  outputPer1M: number;
  cacheReadPer1M: number | null;
  intelligence: number;
  speed: number;
}

interface PricingRow {
  slug: string;
  display_name: string;
  provider: string;
  modality: "text" | "image" | "embedding";
  capabilities: string[];
  context_window: number;
  max_output_tokens: number;
  tasks: string[];
  description: string;
  input_per_1m: string | number;
  output_per_1m: string | number;
  cache_read_per_1m: string | number | null;
  intelligence: number;
  speed: number;
}

function toModel(row: PricingRow): PricedModel {
  return {
    slug: row.slug,
    displayName: row.display_name,
    provider: row.provider,
    modality: row.modality,
    capabilities: row.capabilities ?? [],
    contextWindow: row.context_window,
    maxOutputTokens: row.max_output_tokens,
    tasks: row.tasks ?? [],
    description: row.description,
    inputPer1M: Number(row.input_per_1m),
    outputPer1M: Number(row.output_per_1m),
    cacheReadPer1M: row.cache_read_per_1m === null ? null : Number(row.cache_read_per_1m),
    intelligence: row.intelligence,
    speed: row.speed,
  };
}

/**
 * Last-resort list used only when the database is unreachable. Prices are RAW
 * AWS cost with no markup, so callers must treat `degraded: true` as "do not
 * quote these as final".
 */
function bundled(): PricedModel[] {
  return MODELS.map((m) => ({
    slug: m.slug,
    displayName: m.displayName,
    provider: m.provider,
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
  }));
}

export async function getPricedModels(): Promise<{
  models: PricedModel[];
  degraded: boolean;
}> {
  try {
    const supabase = await createClient();
    // `model_pricing` is granted to anon, so this works signed-out too.
    const { data, error } = await supabase
      .from("model_pricing")
      .select("*")
      .order("input_per_1m", { ascending: true });

    if (error || !data || data.length === 0) {
      return { models: bundled(), degraded: true };
    }
    return { models: (data as PricingRow[]).map(toModel), degraded: false };
  } catch {
    return { models: bundled(), degraded: true };
  }
}
