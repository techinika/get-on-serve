import { NextResponse } from "next/server";
import { recommend } from "@serve/shared";
import { getPricedModels } from "@/lib/pricing";

/**
 * POST /api/recommend
 *
 * "Tell us what you're building, we'll pick the models." Unauthenticated: this
 * is the top of the funnel and must work before signup.
 *
 * Ranking uses the bundled catalog's quality signals (pure computation, no I/O),
 * but the quoted prices are fetched from the database so the costs shown are the
 * real retail ones rather than a markup applied here.
 */

export const runtime = "nodejs";
export const revalidate = 0;

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as {
    task?: string;
    limit?: number;
  };

  const task = (body.task ?? "").trim();
  if (task.length < 3) {
    return NextResponse.json(
      { error: "Describe what you want to build (at least 3 characters)." },
      { status: 400 },
    );
  }

  const limit = Math.min(body.limit ?? 3, 10);
  const ranked = recommend(task, { limit });
  const { models } = await getPricedModels();
  const priceBySlug = new Map(models.map((m) => [m.slug, m]));

  return NextResponse.json({
    task,
    recommendations: ranked.map((r) => {
      const live = priceBySlug.get(r.model.slug);
      const inputPer1M = live?.inputPer1M ?? r.pricing.inputPer1M;
      const outputPer1M = live?.outputPer1M ?? r.pricing.outputPer1M;

      return {
        slug: r.model.slug,
        displayName: r.model.displayName,
        provider: r.model.provider,
        description: r.model.description,
        why: r.reasons,
        contextWindow: r.model.contextWindow,
        capabilities: r.model.capabilities,
        pricing: { inputPer1M, outputPer1M },
        exampleCostUsd: Number(
          ((1000 * inputPer1M + 500 * outputPer1M) / 1_000_000).toFixed(6),
        ),
      };
    }),
  });
}
