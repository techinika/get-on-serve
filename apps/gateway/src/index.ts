import { formatUsd } from "@serve/shared";
import { authorize, extractKey } from "./auth.js";
import type { Ctx, Env } from "./env.js";
import { ApiError } from "./errors.js";
import { enforceRateLimit, enforceTokenLimit } from "./ratelimit.js";
import { chatCompletions } from "./routes/chat.js";
import { embeddings } from "./routes/embeddings.js";
import { sendEmail } from "./routes/emails.js";
import { mailIdentities } from "./routes/identities.js";
import { getModelRoute, listModelsRoute, recommendRoute } from "./routes/models.js";

/**
 * Serve gateway.
 *
 * An OpenAI-compatible façade over Amazon Bedrock. Pointing any OpenAI SDK at
 * `baseURL` with one of our keys is the entire integration:
 *
 *   const openai = new OpenAI({
 *     apiKey: "sk_live_...",
 *     baseURL: "https://api.yourdomain.com/v1",
 *   });
 *
 * Routing is a hand-written switch rather than a framework. At this size a
 * router adds bundle weight and cold-start time for no benefit.
 *
 * Money invariant: this worker never computes a price. It reports observed
 * token counts to Postgres, which owns the rate card, the markup, the balance
 * and the ledger.
 */

const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, x-api-key, x-request-id",
  "access-control-max-age": "86400",
};

export default {
  async fetch(request: Request, env: Env, exec: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const ctx: Ctx = {
      env,
      exec,
      requestId: crypto.randomUUID(),
      startedAt: Date.now(),
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    try {
      const response = await route(request, ctx, url);
      for (const [k, v] of Object.entries(CORS_HEADERS)) response.headers.set(k, v);
      response.headers.set("x-request-id", ctx.requestId);
      return response;
    } catch (err) {
      return handleError(err, ctx);
    }
  },
} satisfies ExportedHandler<Env>;

async function route(request: Request, ctx: Ctx, url: URL): Promise<Response> {
  const path = url.pathname.replace(/\/+$/, "") || "/";

  // ---------------------------------------------------------- public routes
  if (path === "/" || path === "/health") {
    return Response.json({
      status: "ok",
      service: "serve-gateway",
      environment: ctx.env.ENVIRONMENT ?? "production",
      currency: "USD",
      products: ["ai", "mail"],
    });
  }

  // Unauthenticated so the pricing page and model picker work pre-signup.
  if (path === "/v1/models" && request.method === "GET") return listModelsRoute(ctx);
  if (path.startsWith("/v1/models/") && request.method === "GET") {
    return getModelRoute(ctx, decodeURIComponent(path.slice("/v1/models/".length)));
  }
  if (path === "/v1/recommend" && request.method === "POST") {
    return recommendRoute(request, ctx);
  }

  // ------------------------------------------------------ authenticated API
  // Two ways in: a customer API key, or the dashboard acting for a signed-in
  // user via the internal secret. Both resolve to the same AuthContext.
  const credentials = {
    rawKey: extractKey(request),
    accountId: request.headers.get("x-account-id"),
    internalSecret: request.headers.get("x-internal-secret"),
  };

  /*
   * Model-bearing endpoints authorise inside the handler, because the single
   * authorisation round trip also resolves the model and pre-authorises the
   * worst-case spend — which requires reading the body first. Rate limiting
   * therefore happens just after, using the limit the database returned.
   */
  switch (`${request.method} ${path}`) {
    case "POST /v1/chat/completions": {
      const { response, auth } = await chatCompletions(request, ctx, credentials);
      const bucket = auth.key_id ?? auth.account_id;
      await enforceRateLimit(ctx.env, bucket, auth.rpm_limit);
      await enforceTokenLimit(ctx.env, bucket, auth.tpm_limit);
      return response;
    }

    // ------------------------------------------------------------- mail
    case "POST /v1/emails": {
      return sendEmail(request, ctx, { rawKey: credentials.rawKey });
    }
    case "POST /internal/smtp/auth":
    case "POST /internal/smtp/send": {
      if (!ctx.env.SMTP_RELAY_SECRET || request.headers.get("x-relay-secret") !== ctx.env.SMTP_RELAY_SECRET) {
        throw new ApiError(403, "permission_error", "Relay authorization required");
      }
      const smtp = { rawKey: credentials.rawKey, smtp: true };
      if (path.endsWith("/auth")) {
        await authorize(ctx.env, { ...smtp, product: "mail" });
        return Response.json({ ok: true });
      }
      return sendEmail(request, ctx, smtp);
    }

    case "GET /v1/mail/identities": {
      const { response, auth } = await mailIdentities(request, ctx, credentials, "list");
      await enforceRateLimit(ctx.env, auth.key_id ?? auth.account_id, auth.rpm_limit);
      return response;
    }

    case "POST /v1/mail/identities": {
      const { response, auth } = await mailIdentities(request, ctx, credentials, "create");
      await enforceRateLimit(ctx.env, auth.key_id ?? auth.account_id, auth.rpm_limit);
      return response;
    }

    case "POST /v1/mail/identities/verify": {
      const { response, auth } = await mailIdentities(request, ctx, credentials, "verify");
      await enforceRateLimit(ctx.env, auth.key_id ?? auth.account_id, auth.rpm_limit);
      return response;
    }

    case "DELETE /v1/mail/identities": {
      const { response, auth } = await mailIdentities(request, ctx, credentials, "delete");
      await enforceRateLimit(ctx.env, auth.key_id ?? auth.account_id, auth.rpm_limit);
      return response;
    }

    case "POST /v1/embeddings": {
      const { response, auth } = await embeddings(request, ctx, credentials);
      const bucket = auth.key_id ?? auth.account_id;
      await enforceRateLimit(ctx.env, bucket, auth.rpm_limit);
      await enforceTokenLimit(ctx.env, bucket, auth.tpm_limit);
      return response;
    }

    // Lets a developer confirm a key works and check their balance without
    // spending anything — the first thing anyone tries after signing up.
    case "GET /v1/key": {
      const auth = await authorize(ctx.env, credentials);
      await enforceRateLimit(ctx.env, auth.key_id ?? auth.account_id, auth.rpm_limit);
      return Response.json({
        key_id: auth.key_id,
        account_id: auth.account_id,
        currency: "USD",
        balance_usd: formatUsd(auth.balance_micro_usd, 6),
        balance_micro_usd: auth.balance_micro_usd,
        rpm_limit: auth.rpm_limit,
        tpm_limit: auth.tpm_limit,
        prompt_cache: auth.prompt_cache,
        product: auth.product,
        allowed_models: auth.allowed_models.length > 0 ? auth.allowed_models : "all",
        spend_cap_usd:
          auth.spend_cap_micro_usd !== null ? formatUsd(auth.spend_cap_micro_usd, 6) : null,
        spent_usd: formatUsd(auth.spent_micro_usd, 6),
      });
    }

    default:
      throw new ApiError(
        404,
        "invalid_request_error",
        `Unknown endpoint: ${request.method} ${path}`,
        undefined,
        "unknown_endpoint",
      );
  }
}

function handleError(err: unknown, ctx: Ctx): Response {
  if (err instanceof ApiError) {
    return err.toResponse({ ...CORS_HEADERS, "x-request-id": ctx.requestId });
  }

  // Unexpected failures: log with the request id so a customer report can be
  // traced, but never leak internals (which may include AWS detail) to clients.
  console.error("unhandled gateway error", {
    requestId: ctx.requestId,
    error: err instanceof Error ? (err.stack ?? err.message) : String(err),
  });

  return new ApiError(
    500,
    "api_error",
    `Internal server error. Quote request id ${ctx.requestId} to support.`,
    undefined,
    "internal_error",
  ).toResponse({ ...CORS_HEADERS, "x-request-id": ctx.requestId });
}
