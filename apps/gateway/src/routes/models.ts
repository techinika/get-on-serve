import { recommend } from "@serve/shared";
import { loadCatalog } from "../catalog.js";
import type { Ctx } from "../env.js";

/**
 * GET /v1/models — OpenAI-compatible model list.
 *
 * Standard OpenAI fields so existing SDK model pickers work, plus an `serve`
 * extension block with pricing and capabilities. Clients that don't know about
 * it ignore it.
 *
 * Prices here are retail, computed by the database's `model_pricing` view. The
 * worker does no pricing arithmetic.
 */
export async function listModelsRoute(ctx: Ctx): Promise<Response> {
  const { entries, degraded } = await loadCatalog(ctx.env);

  return Response.json(
    {
      object: "list",
      data: entries.map((m) => ({
        id: m.slug,
        object: "model",
        created: 0,
        owned_by: m.provider,
        serve: {
          display_name: m.displayName,
          modality: m.modality,
          capabilities: m.capabilities,
          context_window: m.contextWindow,
          max_output_tokens: m.maxOutputTokens,
          pricing_usd_per_1m: {
            input: m.inputPer1M,
            output: m.outputPer1M,
            cache_read: m.cacheReadPer1M,
          },
          tasks: m.tasks,
          description: m.description,
        },
      })),
      // Signals that prices came from the bundled fallback because the database
      // was unreachable, so a client must not treat them as authoritative.
      ...(degraded ? { warning: "pricing_unavailable_showing_estimates" } : {}),
    },
    {
      headers: {
        "cache-control": degraded ? "no-store" : "public, max-age=300",
      },
    },
  );
}

/** GET /v1/models/:id */
export async function getModelRoute(ctx: Ctx, id: string): Promise<Response> {
  const { entries } = await loadCatalog(ctx.env);
  const model = entries.find((m) => m.slug === id);

  if (!model) {
    return Response.json(
      {
        error: {
          message: `The model '${id}' does not exist`,
          type: "invalid_request_error",
          code: "model_not_found",
        },
      },
      { status: 404 },
    );
  }

  return Response.json({
    id: model.slug,
    object: "model",
    created: 0,
    owned_by: model.provider,
    serve: {
      display_name: model.displayName,
      modality: model.modality,
      capabilities: model.capabilities,
      context_window: model.contextWindow,
      max_output_tokens: model.maxOutputTokens,
      pricing_usd_per_1m: {
        input: model.inputPer1M,
        output: model.outputPer1M,
        cache_read: model.cacheReadPer1M,
      },
      tasks: model.tasks,
      description: model.description,
    },
  });
}

/**
 * POST /v1/recommend — non-standard, and the thing that makes this more than a
 * proxy.
 *
 * Plain-language task description in, ranked models with reasons and real costs
 * out. Unauthenticated on purpose: it is the top of the funnel and should work
 * before anyone signs up.
 */
export async function recommendRoute(request: Request, ctx: Ctx): Promise<Response> {
  const body = (await request.json().catch(() => ({}))) as {
    task?: string;
    limit?: number;
  };

  if (!body.task || body.task.trim().length < 3) {
    return Response.json(
      {
        error: {
          message: "Provide a 'task' describing what you want to build.",
          type: "invalid_request_error",
          param: "task",
        },
      },
      { status: 400 },
    );
  }

  const limit = Math.min(body.limit ?? 3, 10);
  const { entries } = await loadCatalog(ctx.env);

  // Rank using the bundled catalog's quality signals, then attach live retail
  // prices from the database so the quoted costs are the real ones.
  const ranked = recommend(body.task, { limit });
  const priceBySlug = new Map(entries.map((e) => [e.slug, e]));

  return Response.json({
    task: body.task,
    recommendations: ranked.map((r) => {
      const live = priceBySlug.get(r.model.slug);
      const inputPer1M = live?.inputPer1M ?? r.pricing.inputPer1M;
      const outputPer1M = live?.outputPer1M ?? r.pricing.outputPer1M;

      return {
        model: r.model.slug,
        display_name: r.model.displayName,
        provider: r.model.provider,
        why: r.reasons,
        context_window: r.model.contextWindow,
        capabilities: r.model.capabilities,
        pricing_usd_per_1m: { input: inputPer1M, output: outputPer1M },
        example_cost_usd: Number(
          ((1000 * inputPer1M + 500 * outputPer1M) / 1_000_000).toFixed(6),
        ),
        example_basis: "1,000 input + 500 output tokens",
      };
    }),
  });
}
