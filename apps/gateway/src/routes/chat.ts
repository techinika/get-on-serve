import type { ChatCompletionRequest } from "@serve/shared";
import { BedrockClient, BedrockError, type ConverseResponse } from "../bedrock/client.js";
import {
  authorize,
  estimateInputTokens,
  isModelAllowed,
  type AuthContext,
} from "../auth.js";
import { bedrockIdFor, findEntry } from "../catalog.js";
import { parseAutoModel, selectAutoModel } from "../router.js";
import type { Ctx } from "../env.js";
import { ApiError, errors } from "../errors.js";
import { toConverse, type TranslationModel } from "../translate/to-bedrock.js";
import {
  StreamTranslator,
  sse,
  sseDone,
  toChatCompletion,
} from "../translate/to-openai.js";
import * as usage from "../usage.js";
import { cacheKeyFor, readCache, writeCache } from "../cache.js";

/**
 * POST /v1/chat/completions
 *
 * Order of operations matters here: the body is parsed BEFORE authorisation,
 * because authorisation is a single database call that also resolves the model
 * and pre-authorises the worst-case spend — and it needs the model slug and
 * max_tokens to do that. One round trip instead of two.
 */

/** A model in the fallback chain, resolved to what Bedrock needs. */
interface Candidate extends TranslationModel {
  bedrockId: string;
  provider?: string;
}

export async function chatCompletions(
  request: Request,
  ctx: Ctx,
  credentials: { rawKey?: string | null; accountId?: string | null; internalSecret?: string | null },
): Promise<{ response: Response; auth: AuthContext }> {
  const body = (await request.json().catch(() => {
    throw errors.badRequest("Request body must be valid JSON");
  })) as ChatCompletionRequest;

  if (!body.model) throw errors.badRequest("Missing required parameter: 'model'", "model");
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    throw errors.badRequest("Missing required parameter: 'messages'", "messages");
  }

  const requestedMaxTokens = body.max_completion_tokens ?? body.max_tokens ?? 0;

  /*
   * Automatic model selection.
   *
   * Resolved BEFORE authorisation so the chosen slug goes through exactly the
   * same allowlist, spend-cap and solvency checks as an explicitly named model.
   * Routing must not become a way to bypass a key's restrictions.
   */
  let autoReason: string | undefined;
  let effectiveModel = body.model;
  const tier = parseAutoModel(body.model);
  if (tier) {
    const picked = await selectAutoModel(ctx.env, body.messages, tier, {
      requireTools: Array.isArray(body.tools) && body.tools.length > 0,
    });
    if (!picked) {
      throw errors.badRequest(
        "No model in the catalog can serve this request. Name a model explicitly — see GET /v1/models.",
        "model",
      );
    }
    effectiveModel = picked.entry.slug;
    autoReason = picked.reason;
  }

  // Authenticate, enforce allowlist and spend cap, resolve the Bedrock model id
  // and confirm solvency — all in one call, all against live database state.
  const auth = await authorize(ctx.env, {
    ...credentials,
    modelSlug: effectiveModel,
    maxOutputTokens: requestedMaxTokens,
    estInputTokens: estimateInputTokens(body.messages),
  });

  const resolved = auth.model;
  if (!resolved) throw errors.modelNotFound(effectiveModel);
  if (resolved.modality === "embedding") {
    throw errors.badRequest(
      `'${resolved.slug}' is an embedding model. Use POST /v1/embeddings instead.`,
      "model",
    );
  }

  // Tell the caller what "auto" resolved to. Without this, debugging a routed
  // request means guessing which model answered.
  const autoHeaders: Record<string, string> = autoReason
    ? { "x-model-selected": resolved.slug, "x-model-reason": autoReason }
    : {};

  const primary: Candidate = {
    slug: resolved.slug,
    bedrockId: resolved.bedrock_id,
    provider: resolved.provider,
    capabilities: resolved.capabilities,
    maxOutputTokens: resolved.max_output_tokens,
    supportsPromptCache: resolved.supports_prompt_cache,
  };

  // Caching and guardrails are account/platform policy, not request options, so
  // they come from the authorise call rather than from the caller's body.
  const translated = toConverse(body, primary, {
    promptCache: auth.prompt_cache,
    guardrail: auth.guardrail ?? undefined,
  });

  // Fallback chain. These are resolved from the catalog cache rather than via
  // extra authorisation round trips — acceptable because billing is still
  // computed in the database from whichever slug actually served the request.
  const chain: Candidate[] = [primary];
  for (const slug of body.fallbacks ?? []) {
    if (!isModelAllowed(auth, slug)) continue;
    const entry = await findEntry(ctx.env, slug);
    if (!entry || entry.modality === "embedding") continue;
    const bedrockId = await bedrockIdFor(ctx.env, entry.slug);
    if (!bedrockId) continue;
    chain.push({
      slug: entry.slug,
      bedrockId,
      provider: entry.provider,
      capabilities: entry.capabilities,
      maxOutputTokens: entry.maxOutputTokens,
      supportsPromptCache: entry.supportsPromptCache,
    });
  }

  const client = bedrockFor(ctx, auth);

  const response = body.stream
    ? streamResponse(ctx, auth, client, chain, body, translated.body, autoHeaders)
    : await jsonResponse(ctx, auth, client, chain, body, translated.body, autoHeaders);

  return { response, auth };
}

/**
 * BYO-key mode: when an account supplies its own Bedrock credentials we sign
 * with those. Their AWS bill, their quota, our routing and tooling.
 */
export function bedrockFor(ctx: Ctx, auth: AuthContext): BedrockClient {
  if (auth.byo_access_key_id && auth.byo_secret_key) {
    return new BedrockClient({
      accessKeyId: auth.byo_access_key_id,
      secretAccessKey: auth.byo_secret_key,
      region: auth.byo_region ?? ctx.env.AWS_REGION,
    });
  }
  return new BedrockClient({
    accessKeyId: ctx.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: ctx.env.AWS_SECRET_ACCESS_KEY,
    region: ctx.env.AWS_REGION,
  });
}

// --------------------------------------------------------------- non-stream

async function jsonResponse(
  ctx: Ctx,
  auth: AuthContext,
  client: BedrockClient,
  chain: Candidate[],
  req: ChatCompletionRequest,
  converseBody: ReturnType<typeof toConverse>["body"],
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  // Opt-in exact-match cache. A hit never reaches Bedrock, so the database
  // bills it at zero.
  const cacheable = req.cache === true && !req.tools;
  const cacheKey = cacheable ? await cacheKeyFor(chain[0]!.slug, converseBody) : null;

  if (cacheKey) {
    const hit = await readCache(ctx.env, cacheKey);
    if (hit) {
      usage.record(ctx, {
        auth,
        modelSlug: chain[0]!.slug,
        provider: chain[0]!.provider,
        endpoint: "chat.completions",
        usage: { inputTokens: 0, outputTokens: 0 },
        latencyMs: Date.now() - ctx.startedAt,
        statusCode: 200,
        streamed: false,
        cacheHit: true,
      });
      return json(hit, { "x-cache": "HIT", ...extraHeaders });
    }
  }

  let lastError: BedrockError | undefined;

  for (const [index, model] of chain.entries()) {
    try {
      const res: ConverseResponse = await client.converse(model.bedrockId, converseBody);

      // A guardrail block comes back as a normal 200 with stopReason
      // "guardrail_intervened" — it is not an error from Bedrock's point of
      // view. Billing still applies: the tokens were processed upstream.
      const blocked = res.stopReason === "guardrail_intervened";
      const completion = toChatCompletion(res, model.slug);

      usage.record(ctx, {
        auth,
        modelSlug: model.slug,
        provider: model.provider,
        endpoint: "chat.completions",
        usage: {
          inputTokens: res.usage?.inputTokens ?? 0,
          outputTokens: res.usage?.outputTokens ?? 0,
          cacheReadTokens: res.usage?.cacheReadInputTokens,
          cacheWriteTokens: res.usage?.cacheWriteInputTokens,
        },
        latencyMs: Date.now() - ctx.startedAt,
        statusCode: 200,
        errorCode: blocked ? "content_filter" : undefined,
        streamed: false,
        cacheHit: false,
      });

      // Never cache a filtered response: the block is a property of the policy,
      // not of the prompt, and policy can change.
      if (cacheKey && !blocked) {
        ctx.exec.waitUntil(writeCache(ctx.env, cacheKey, completion));
      }

      return json(completion, {
        "x-cache": "MISS",
        ...extraHeaders,
        ...(index > 0 ? { "x-fallback-model": model.slug } : {}),
      });
    } catch (err) {
      if (!(err instanceof BedrockError)) throw err;
      lastError = err;

      // Only transient failures are worth retrying. A 400 means the request
      // itself is wrong, so the next model will reject it too.
      if (!err.isRetryable || index === chain.length - 1) break;
    }
  }

  const err = lastError!;
  usage.record(ctx, {
    auth,
    modelSlug: chain[0]!.slug,
    provider: chain[0]!.provider,
    endpoint: "chat.completions",
    usage: { inputTokens: 0, outputTokens: 0 },
    latencyMs: Date.now() - ctx.startedAt,
    statusCode: err.statusCode,
    errorCode: err.awsCode,
    streamed: false,
    cacheHit: false,
  });

  throw translateBedrockError(err);
}

// ------------------------------------------------------------------ stream

function streamResponse(
  ctx: Ctx,
  auth: AuthContext,
  client: BedrockClient,
  chain: Candidate[],
  req: ChatCompletionRequest,
  converseBody: ReturnType<typeof toConverse>["body"],
  extraHeaders: Record<string, string> = {},
): Response {
  const includeUsage = req.stream_options?.include_usage === true;
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();

  // Detached from the response so headers flush immediately and the client sees
  // the connection open before the first token.
  ctx.exec.waitUntil(
    (async () => {
      let translator: StreamTranslator | undefined;
      let model = chain[0]!;
      let ttftMs: number | undefined;

      try {
        let lastError: BedrockError | undefined;
        let started = false;

        for (const [index, candidate] of chain.entries()) {
          model = candidate;
          translator = new StreamTranslator(candidate.slug);

          try {
            for await (const event of client.converseStream(candidate.bedrockId, converseBody)) {
              for (const chunk of translator.handle(event)) {
                if (ttftMs === undefined && chunk.choices[0]?.delta?.content) {
                  ttftMs = Date.now() - ctx.startedAt;
                }
                started = true;
                await writer.write(sse(chunk));
              }
            }
            lastError = undefined;
            break;
          } catch (err) {
            if (!(err instanceof BedrockError)) throw err;
            lastError = err;

            // Once bytes are on the wire we cannot transparently switch models —
            // the client already holds a partial message.
            if (started || !err.isRetryable || index === chain.length - 1) break;
          }
        }

        if (lastError) {
          const api = translateBedrockError(lastError);
          await writer.write(sse(api.toBody()));
          usage.record(ctx, {
            auth,
            modelSlug: model.slug,
            provider: model.provider,
            endpoint: "chat.completions",
            usage: { inputTokens: 0, outputTokens: 0 },
            latencyMs: Date.now() - ctx.startedAt,
            statusCode: lastError.statusCode,
            errorCode: lastError.awsCode,
            streamed: true,
            cacheHit: false,
          });
        } else if (translator) {
          if (includeUsage) await writer.write(sse(translator.usageChunk()));

          usage.record(ctx, {
            auth,
            modelSlug: model.slug,
            provider: model.provider,
            endpoint: "chat.completions",
            usage: {
              inputTokens: translator.usage?.inputTokens ?? 0,
              outputTokens: translator.usage?.outputTokens ?? 0,
              cacheReadTokens: translator.usage?.cacheReadInputTokens,
              cacheWriteTokens: translator.usage?.cacheWriteInputTokens,
            },
            latencyMs: Date.now() - ctx.startedAt,
            ttftMs,
            statusCode: 200,
            streamed: true,
            cacheHit: false,
          });
        }

        await writer.write(sseDone());
      } catch (err) {
        // The status line is already sent, so an SSE error frame is the only
        // channel left to report a failure.
        const message = err instanceof Error ? err.message : "Internal error";
        await writer
          .write(sse(new ApiError(500, "api_error", message).toBody()))
          .catch(() => {});
        await writer.write(sseDone()).catch(() => {});
      } finally {
        await writer.close().catch(() => {});
      }
    })(),
  );

  return new Response(readable, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      // Stops nginx and similar proxies from buffering, which would destroy
      // time-to-first-token for self-hosted clients.
      "x-accel-buffering": "no",
      ...extraHeaders,
    },
  });
}

// ------------------------------------------------------------------ helpers

function json(payload: unknown, headers: Record<string, string> = {}): Response {
  return Response.json(payload, {
    headers: { "content-type": "application/json", ...headers },
  });
}

/** Maps Bedrock failures onto the OpenAI error vocabulary clients expect. */
export function translateBedrockError(err: BedrockError): ApiError {
  switch (err.awsCode) {
    case "ThrottlingException":
    case "TooManyRequestsException":
      return new ApiError(
        429,
        "rate_limit_error",
        "Upstream model is rate limited. Retry shortly, or pass `fallbacks` to route around it.",
        undefined,
        "upstream_rate_limit",
      );
    case "ValidationException":
      return new ApiError(400, "invalid_request_error", err.message, undefined, "validation_error");
    case "AccessDeniedException":
      // Almost always means model access is not enabled in the Bedrock console —
      // our problem, not the caller's, so don't blame them for it.
      return new ApiError(
        502,
        "api_error",
        "The platform is not currently authorised for this model. We have been notified.",
        undefined,
        "model_access_denied",
      );
    case "ModelTimeoutException":
      return new ApiError(504, "api_error", "Model timed out.", undefined, "model_timeout");
    case "ServiceUnavailableException":
    case "InternalServerException":
      return new ApiError(
        503,
        "api_error",
        "Model temporarily unavailable.",
        undefined,
        "upstream_unavailable",
      );
    default:
      return new ApiError(
        err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 502,
        "api_error",
        err.message,
        undefined,
        err.awsCode,
      );
  }
}
