import { MODELS, type ModelSpec, type TaskTag } from "./catalog";
import { DEFAULT_PRICING, retailCard, type PricingPolicy } from "./pricing";

/**
 * Maps free-text task descriptions onto catalog models.
 *
 * Intentionally rule-based rather than LLM-backed: recommendations are
 * deterministic, return in <1ms, cost nothing to serve, and can't hallucinate a
 * model slug that doesn't exist. An LLM router here would be slower and less
 * reliable than keyword matching over a 14-model catalog.
 */

const KEYWORDS: Record<TaskTag, string[]> = {
  coding: ["code", "coding", "program", "debug", "refactor", "function", "repo", "sql", "script", "developer", "api", "test"],
  agents: ["agent", "tool", "function call", "workflow", "automation", "orchestrat", "autonomous", "mcp"],
  reasoning: ["reason", "math", "logic", "proof", "analy", "complex", "strategy", "plan", "research", "hard"],
  summarization: ["summar", "tldr", "digest", "abstract", "brief", "recap", "condense", "meeting note"],
  extraction: ["extract", "parse", "structured", "json", "field", "invoice", "receipt", "form", "scrape", "entity"],
  classification: ["classif", "categor", "label", "tag", "sentiment", "moderat", "route", "triage", "spam", "intent"],
  translation: ["translat", "language", "multiling", "localiz", "swahili", "french", "spanish", "arabic"],
  creative: ["story", "creative", "poem", "fiction", "script", "marketing", "copy", "brand", "blog", "content"],
  vision: ["image", "vision", "photo", "picture", "screenshot", "ocr", "diagram", "chart", "visual", "scan"],
  rag: ["rag", "retrieval", "document", "knowledge base", "pdf", "long context", "search my", "context", "corpus"],
  bulk: ["bulk", "volume", "batch", "millions", "cheap", "scale", "thousands", "high throughput", "mass"],
  chat: ["chat", "chatbot", "assistant", "conversation", "support", "customer", "faq", "q&a", "helpdesk"],
  search: ["embed", "vector", "semantic search", "similarity", "nearest neighbor", "index"],
};

/** Signals that the user cares about price over quality, or vice versa. */
const CHEAP_SIGNALS = ["cheap", "cheapest", "budget", "low cost", "affordable", "inexpensive", "save money", "bulk", "high volume"];
const QUALITY_SIGNALS = ["best", "smartest", "highest quality", "most capable", "frontier", "accurate", "state of the art", "complex", "hard"];
const SPEED_SIGNALS = ["fast", "fastest", "low latency", "realtime", "real-time", "instant", "snappy", "responsive"];

export interface Recommendation {
  model: ModelSpec;
  score: number;
  reasons: string[];
  /** Retail price the customer would pay. */
  pricing: { inputPer1M: number; outputPer1M: number };
  /** Illustrative cost for a 1K-in / 500-out request, in USD. */
  exampleCostUsd: number;
}

export interface RecommendOptions {
  limit?: number;
  policy?: PricingPolicy;
  /** Restrict to a modality, e.g. only embedding models. */
  needsEmbedding?: boolean;
}

export function detectTasks(input: string): TaskTag[] {
  const text = input.toLowerCase();
  const hits: TaskTag[] = [];
  for (const [tag, words] of Object.entries(KEYWORDS) as [TaskTag, string[]][]) {
    if (words.some((w) => text.includes(w))) hits.push(tag);
  }
  // Nothing matched: treat it as general chat rather than returning nothing.
  return hits.length > 0 ? hits : ["chat"];
}

export function recommend(input: string, opts: RecommendOptions = {}): Recommendation[] {
  const { limit = 3, policy = DEFAULT_PRICING } = opts;
  const text = input.toLowerCase();
  const tasks = detectTasks(input);

  const wantsCheap = CHEAP_SIGNALS.some((s) => text.includes(s));
  const wantsQuality = QUALITY_SIGNALS.some((s) => text.includes(s));
  const wantsSpeed = SPEED_SIGNALS.some((s) => text.includes(s));
  const wantsEmbedding = opts.needsEmbedding ?? tasks.includes("search");

  const pool = MODELS.filter((m) =>
    wantsEmbedding ? m.modality === "embedding" : m.modality === "text",
  );

  const scored = pool.map((model): Recommendation => {
    const reasons: string[] = [];
    let score = 0;

    const matched = tasks.filter((t) => model.tasks.includes(t));
    score += matched.length * 10;
    if (matched.length > 0) {
      reasons.push(`Suited to ${matched.join(", ")}`);
    }

    // Vision is a hard requirement, not a preference: a model without it simply
    // cannot do the job.
    if (tasks.includes("vision")) {
      if (model.capabilities.includes("vision")) {
        score += 15;
        reasons.push("Accepts image input");
      } else {
        score -= 1000;
      }
    }
    if (tasks.includes("agents") || tasks.includes("extraction")) {
      if (model.capabilities.includes("tools")) {
        score += 8;
        reasons.push("Supports tool / function calling");
      } else {
        score -= 20;
      }
    }

    if (wantsQuality) {
      score += model.intelligence * 6;
      if (model.intelligence >= 5) reasons.push("Top-tier capability");
    }
    if (wantsSpeed) {
      score += model.speed * 6;
      if (model.speed >= 5) reasons.push("Lowest latency tier");
    }
    if (wantsCheap) {
      // Cheaper models score higher; log keeps the 400x price spread from
      // completely dominating every other signal.
      score += 30 / Math.log10(10 + model.inputPer1M * 100);
      if (model.inputPer1M < 0.1) reasons.push("Lowest cost per token");
    }

    // With no explicit preference, favour value: capability per dollar.
    if (!wantsCheap && !wantsQuality && !wantsSpeed) {
      score += model.intelligence * 3;
      score += 8 / Math.log10(10 + model.inputPer1M * 50);
    }

    if (tasks.includes("rag") && model.contextWindow >= 200_000) {
      score += 6;
      reasons.push(`${(model.contextWindow / 1000).toFixed(0)}K context window`);
    }

    const retail = retailCard(model, policy);
    const exampleCostUsd =
      (1000 * retail.inputPer1M + 500 * retail.outputPer1M) / 1_000_000;

    return {
      model,
      score: Math.round(score * 100) / 100,
      reasons: reasons.slice(0, 3),
      pricing: { inputPer1M: retail.inputPer1M, outputPer1M: retail.outputPer1M },
      exampleCostUsd: Number(exampleCostUsd.toFixed(6)),
    };
  });

  return scored
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
