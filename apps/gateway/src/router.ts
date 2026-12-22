import { recommend, type ChatMessage } from "@serve/shared";
import { loadCatalog, type CatalogEntry } from "./catalog.js";
import type { Env } from "./env.js";

/**
 * Automatic model selection for `"model": "auto"` (and the `auto:*` variants).
 *
 * Routes a request to a model chosen from the prompt rather than from a
 * hard-coded slug. The pitch is straightforward: most production traffic is
 * simple enough for a cheap model, but teams default to an expensive one
 * because picking per-request is tedious.
 *
 * DESIGN NOTE — why this is rule-based.
 *
 * The obvious implementation is "ask a small model to classify the prompt, then
 * route". That was rejected: it adds a full inference round trip to every
 * request (latency the customer pays for), costs tokens on every call, and can
 * return a model slug that does not exist. Keyword scoring over a small catalog
 * is deterministic, adds well under a millisecond, and costs nothing.
 *
 * It is also deliberately NOT escalation-on-low-confidence. Detecting that a
 * response was inadequate is unreliable, and retrying doubles the bill on
 * exactly the requests that were already expensive. A caller who wants that can
 * express it explicitly with `fallbacks`.
 *
 * Tiers map to intent:
 *   auto / auto:balanced — best value for the detected task
 *   auto:cheap           — cheapest model that can do the job
 *   auto:quality         — most capable model for the job
 */

export type AutoTier = "cheap" | "balanced" | "quality";

const AUTO_PREFIX = "auto";

/** Recognises "auto", "auto:cheap", "auto:quality", "auto:balanced". */
export function parseAutoModel(model: string): AutoTier | null {
  const value = model.trim().toLowerCase();
  if (value === AUTO_PREFIX) return "balanced";
  if (!value.startsWith(`${AUTO_PREFIX}:`)) return null;

  const tier = value.slice(AUTO_PREFIX.length + 1);
  if (tier === "cheap" || tier === "balanced" || tier === "quality") return tier;
  return null;
}

/** Flattens the conversation into the text the recommender scores. */
function promptText(messages: ChatMessage[]): string {
  const parts: string[] = [];
  for (const m of messages) {
    if (typeof m.content === "string") {
      parts.push(m.content);
    } else if (Array.isArray(m.content)) {
      for (const p of m.content) {
        if (p.type === "text") parts.push(p.text);
        // An image part is itself a strong signal, and the recommender treats
        // vision as a hard requirement rather than a preference.
        else if (p.type === "image_url") parts.push("image photo picture vision");
      }
    }
  }
  // Cap the input: scoring is keyword-based, so a 200K-token conversation adds
  // no signal over its first few thousand characters.
  return parts.join("\n").slice(0, 4000);
}

export interface AutoSelection {
  entry: CatalogEntry;
  tier: AutoTier;
  /** Why this model was chosen, surfaced in a response header. */
  reason: string;
}

/**
 * Picks a model. Returns null when nothing in the catalog is eligible, so the
 * caller can fail with a clear message rather than silently guessing.
 */
export async function selectAutoModel(
  env: Env,
  messages: ChatMessage[],
  tier: AutoTier,
  opts: { requireTools?: boolean; allowed?: string[] } = {},
): Promise<AutoSelection | null> {
  const { entries } = await loadCatalog(env);
  const text = promptText(messages);

  // Bias the recommender toward the requested tier using the same vocabulary it
  // already scores, rather than bolting on a second ranking mechanism.
  const hint =
    tier === "cheap"
      ? " cheap low cost high volume bulk"
      : tier === "quality"
        ? " best smartest highest quality most capable complex"
        : "";

  const ranked = recommend(text + hint, { limit: 10 });

  const bySlug = new Map(entries.map((e) => [e.slug, e]));
  const eligible = ranked
    .map((r) => ({ rec: r, entry: bySlug.get(r.model.slug) }))
    .filter((x): x is { rec: (typeof ranked)[0]; entry: CatalogEntry } => {
      if (!x.entry) return false;                      // not enabled in this deployment
      if (x.entry.modality !== "text") return false;
      // Tool calling is a hard requirement: a model without it cannot satisfy
      // the request at all, so it must never be auto-selected.
      if (opts.requireTools && !x.entry.capabilities.includes("tools")) return false;
      if (opts.allowed?.length && !opts.allowed.includes(x.entry.slug)) return false;
      return true;
    });

  if (eligible.length === 0) return null;

  // The recommender already orders by fit. For the explicit cheap/quality
  // tiers, re-sort the shortlist on the dimension the caller actually asked
  // for — fit alone would otherwise return a mid-priced compromise.
  const shortlist = eligible.slice(0, 4);
  if (tier === "cheap") {
    shortlist.sort((a, b) => a.entry.inputPer1M - b.entry.inputPer1M);
  } else if (tier === "quality") {
    shortlist.sort((a, b) => b.entry.intelligence - a.entry.intelligence);
  }

  const chosen = shortlist[0]!;
  const why = chosen.rec.reasons[0] ?? "best overall fit";

  return {
    entry: chosen.entry,
    tier,
    reason: `${tier}: ${why}`,
  };
}
