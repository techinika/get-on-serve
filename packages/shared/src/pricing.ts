/**
 * All money in this system is an integer count of **micro-USD** (1e-6 USD).
 * USD is the only unit of account; local currency exists solely at the payment
 * boundary, where Pesapal needs it.
 *
 * Rationale: token costs routinely land around $0.000004. Floating point
 * accumulation over millions of requests drifts, and Postgres `numeric` is
 * slow to aggregate. Integers are exact and `bigint`-safe up to ~$9 trillion.
 *
 * ──────────────────────────────────────────────────────────────────────────
 * NOT THE BILLING AUTHORITY.
 *
 * Billing is computed exclusively by `public.calc_request_cost()` in Postgres
 * (see supabase/migrations/0006_pricing_authority.sql). The functions here
 * exist for display and estimation only — quoting prices on the pricing page,
 * showing an approximate cost in the playground.
 *
 * They intentionally mirror the SQL arithmetic exactly, and the test suites on
 * both sides assert the same reference figures (1,000 in / 500 out on Sonnet =
 * 10,500 micro-USD upstream, 12,600 billed at 1.20x). If the two ever diverge,
 * one of those suites fails.
 *
 * Never call these to decide what to charge someone.
 * ──────────────────────────────────────────────────────────────────────────
 *
 * Handy identity, used on both sides:
 *   cost_usd       = tokens * pricePer1M / 1e6
 *   cost_micro_usd = cost_usd * 1e6 = tokens * pricePer1M
 * So micro-USD cost is simply `tokens * pricePer1M`.
 */

export const MICRO = 1_000_000;

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export interface RateCard {
  inputPer1M: number;
  outputPer1M: number;
  cacheReadPer1M?: number;
  cacheWritePer1M?: number;
}

export interface CostBreakdown {
  /** What AWS bills us. */
  upstreamMicroUsd: number;
  /** What we bill the customer, after markup and minimum. */
  billedMicroUsd: number;
  marginMicroUsd: number;
}

export interface PricingPolicy {
  /** 1.20 => +20% over raw Bedrock cost. */
  markup: number;
  /**
   * Floor charge per request. Without this, sub-cent requests round to zero
   * and high-volume cheap-model traffic generates infrastructure cost with no
   * revenue. 1000 micro-USD = $0.001.
   */
  minBillableMicroUsd: number;
}

export const DEFAULT_PRICING: PricingPolicy = {
  markup: 1.2,
  minBillableMicroUsd: 1000,
};

/** Raw AWS cost for a request, in micro-USD. Always rounded up. */
export function upstreamCost(usage: TokenUsage, card: RateCard): number {
  const cacheRead = usage.cacheReadTokens ?? 0;
  const cacheWrite = usage.cacheWriteTokens ?? 0;

  // Bedrock reports cache-read tokens separately from inputTokens, so they are
  // additive rather than a subset. Fall back to the input rate when a model
  // has no distinct cache pricing.
  const total =
    usage.inputTokens * card.inputPer1M +
    usage.outputTokens * card.outputPer1M +
    cacheRead * (card.cacheReadPer1M ?? card.inputPer1M) +
    cacheWrite * (card.cacheWritePer1M ?? card.inputPer1M);

  return Math.ceil(total);
}

export function priceRequest(
  usage: TokenUsage,
  card: RateCard,
  policy: PricingPolicy = DEFAULT_PRICING,
): CostBreakdown {
  const upstreamMicroUsd = upstreamCost(usage, card);
  const marked = Math.ceil(upstreamMicroUsd * policy.markup);
  const billedMicroUsd = Math.max(marked, policy.minBillableMicroUsd);

  return {
    upstreamMicroUsd,
    billedMicroUsd,
    marginMicroUsd: billedMicroUsd - upstreamMicroUsd,
  };
}

/** Customer-facing rate card: AWS price with markup applied. */
export function retailCard(card: RateCard, policy: PricingPolicy = DEFAULT_PRICING): RateCard {
  const up = (n: number | undefined) =>
    n === undefined ? undefined : Number((n * policy.markup).toFixed(6));
  return {
    inputPer1M: Number((card.inputPer1M * policy.markup).toFixed(6)),
    outputPer1M: Number((card.outputPer1M * policy.markup).toFixed(6)),
    cacheReadPer1M: up(card.cacheReadPer1M),
    cacheWritePer1M: up(card.cacheWritePer1M),
  };
}

/**
 * Worst-case cost of a request before we run it, used to decide whether a
 * balance can cover it. Deliberately pessimistic: assumes max_tokens output is
 * fully consumed. Prevents a near-zero balance from funding a 64K-token
 * generation.
 */
export function maxPossibleCost(
  estimatedInputTokens: number,
  maxOutputTokens: number,
  card: RateCard,
  policy: PricingPolicy = DEFAULT_PRICING,
): number {
  return priceRequest(
    { inputTokens: estimatedInputTokens, outputTokens: maxOutputTokens },
    card,
    policy,
  ).billedMicroUsd;
}

/**
 * Rough token estimate for pre-flight balance checks only. ~3.6 chars/token is
 * a reasonable average across English prose and code. Never used for billing —
 * billing always uses Bedrock's reported token counts.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.6);
}

export const formatUsd = (microUsd: number, fractionDigits = 4): string =>
  `$${(microUsd / MICRO).toFixed(fractionDigits)}`;

export const usdToMicro = (usd: number): number => Math.round(usd * MICRO);
export const microToUsd = (micro: number): number => micro / MICRO;
