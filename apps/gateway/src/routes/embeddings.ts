import type { EmbeddingRequest, EmbeddingResponse } from "@serve/shared";
import { BedrockClient, BedrockError } from "../bedrock/client.js";
import { authorize, estimateInputTokens, type AuthContext } from "../auth.js";
import type { Ctx } from "../env.js";
import { errors } from "../errors.js";
import * as usage from "../usage.js";
import { bedrockFor, translateBedrockError } from "./chat.js";

/**
 * POST /v1/embeddings
 *
 * Converse does not cover embeddings, so this uses InvokeModel with each
 * provider's native body shape. Titan and Cohere differ enough to need separate
 * branches — exactly the per-provider adapter work that Converse saves us
 * everywhere else.
 */
export async function embeddings(
  request: Request,
  ctx: Ctx,
  credentials: { rawKey?: string | null; accountId?: string | null; internalSecret?: string | null },
): Promise<{ response: Response; auth: AuthContext }> {
  const body = (await request.json().catch(() => {
    throw errors.badRequest("Request body must be valid JSON");
  })) as EmbeddingRequest;

  if (!body.model) throw errors.badRequest("Missing required parameter: 'model'", "model");
  if (!body.input) throw errors.badRequest("Missing required parameter: 'input'", "input");

  const inputs = Array.isArray(body.input) ? body.input : [body.input];
  if (inputs.length === 0) throw errors.badRequest("'input' must not be empty", "input");
  if (inputs.length > 96) {
    throw errors.badRequest("A maximum of 96 inputs per request is supported", "input");
  }

  const auth = await authorize(ctx.env, {
    ...credentials,
    modelSlug: body.model,
    maxOutputTokens: 0,
    estInputTokens: estimateInputTokens(inputs),
  });

  const model = auth.model;
  if (!model) throw errors.modelNotFound(body.model);
  if (model.modality !== "embedding") {
    throw errors.badRequest(
      `'${model.slug}' is not an embedding model. Use POST /v1/chat/completions instead.`,
      "model",
    );
  }

  const client = bedrockFor(ctx, auth);

  try {
    const { vectors, tokens } =
      model.provider === "cohere"
        ? await cohereEmbed(client, model.bedrock_id, inputs, body)
        : await titanEmbed(client, model.bedrock_id, inputs, body);

    usage.record(ctx, {
      auth,
      modelSlug: model.slug,
      provider: model.provider,
      endpoint: "embeddings",
      usage: { inputTokens: tokens, outputTokens: 0 },
      latencyMs: Date.now() - ctx.startedAt,
      statusCode: 200,
      streamed: false,
      cacheHit: false,
    });

    const response: EmbeddingResponse = {
      object: "list",
      data: vectors.map((embedding, index) => ({
        object: "embedding" as const,
        index,
        embedding,
      })),
      model: model.slug,
      usage: { prompt_tokens: tokens, total_tokens: tokens },
    };

    return { response: Response.json(response), auth };
  } catch (err) {
    if (!(err instanceof BedrockError)) throw err;

    usage.record(ctx, {
      auth,
      modelSlug: model.slug,
      provider: model.provider,
      endpoint: "embeddings",
      usage: { inputTokens: 0, outputTokens: 0 },
      latencyMs: Date.now() - ctx.startedAt,
      statusCode: err.statusCode,
      errorCode: err.awsCode,
      streamed: false,
      cacheHit: false,
    });
    throw translateBedrockError(err);
  }
}

/** Cohere batches natively: one call handles every input. */
async function cohereEmbed(
  client: BedrockClient,
  bedrockId: string,
  inputs: string[],
  req: EmbeddingRequest,
): Promise<{ vectors: number[][]; tokens: number }> {
  const res = await client.invoke<{ embeddings: number[][] }>(bedrockId, {
    texts: inputs,
    // Cohere's retrieval quality depends materially on this being set correctly.
    input_type: req.input_type ?? "search_document",
    truncate: "END",
  });

  return { vectors: res.embeddings ?? [], tokens: estimateBatchTokens(inputs) };
}

/**
 * Titan accepts one string per call, so a batch becomes N calls. Chunked to stay
 * well inside the Workers concurrent-subrequest limit.
 */
async function titanEmbed(
  client: BedrockClient,
  bedrockId: string,
  inputs: string[],
  req: EmbeddingRequest,
): Promise<{ vectors: number[][]; tokens: number }> {
  const vectors: number[][] = [];
  let tokens = 0;
  const BATCH = 6;

  for (let i = 0; i < inputs.length; i += BATCH) {
    const results = await Promise.all(
      inputs.slice(i, i + BATCH).map((text) =>
        client.invoke<{ embedding: number[]; inputTextTokenCount: number }>(bedrockId, {
          inputText: text,
          ...(req.dimensions ? { dimensions: req.dimensions } : {}),
          normalize: true,
        }),
      ),
    );
    for (const r of results) {
      vectors.push(r.embedding ?? []);
      tokens += r.inputTextTokenCount ?? 0;
    }
  }

  return { vectors, tokens };
}

/**
 * Cohere does not report token counts. This approximation is used for billing,
 * so it deliberately rounds up — under-counting would mean serving tokens we
 * never charge for.
 */
function estimateBatchTokens(inputs: string[]): number {
  return inputs.reduce((sum, text) => sum + Math.ceil(text.length / 3.6), 0);
}
