import type { OpenAIErrorBody } from "@serve/shared";

/**
 * All errors leaving the gateway use OpenAI's error envelope. Client SDKs parse
 * `error.type` and `error.code` to decide whether to retry, so matching the
 * shape exactly is what makes drop-in compatibility actually work.
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly type: string,
    message: string,
    readonly param?: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }

  toBody(): OpenAIErrorBody {
    return {
      error: {
        message: this.message,
        type: this.type,
        param: this.param ?? null,
        code: this.code ?? null,
      },
    };
  }

  toResponse(extraHeaders: Record<string, string> = {}): Response {
    return Response.json(this.toBody(), {
      status: this.status,
      headers: { "content-type": "application/json", ...extraHeaders },
    });
  }
}

export const errors = {
  noKey: () =>
    new ApiError(
      401,
      "invalid_request_error",
      "No API key provided. Send it as 'Authorization: Bearer sk_live_...'.",
      undefined,
      "missing_api_key",
    ),

  badKey: () =>
    new ApiError(
      401,
      "invalid_request_error",
      "Incorrect API key provided. Find your keys at /dashboard/keys.",
      undefined,
      "invalid_api_key",
    ),

  suspended: () =>
    new ApiError(
      403,
      "permission_error",
      "This account is suspended. Contact support.",
      undefined,
      "account_suspended",
    ),

  insufficientCredit: (balanceUsd: string) =>
    new ApiError(
      402,
      "insufficient_quota",
      `Insufficient credit (balance ${balanceUsd}). Top up at /dashboard/billing.`,
      undefined,
      "insufficient_credit",
    ),

  spendCap: () =>
    new ApiError(
      402,
      "insufficient_quota",
      "This API key has reached its spend cap. Raise it at /dashboard/keys.",
      undefined,
      "spend_cap_reached",
    ),

  modelNotFound: (slug: string) =>
    new ApiError(
      404,
      "invalid_request_error",
      `The model '${slug}' does not exist or you do not have access to it. See GET /v1/models.`,
      "model",
      "model_not_found",
    ),

  modelNotAllowed: (slug: string) =>
    new ApiError(
      403,
      "permission_error",
      `This API key is not permitted to use '${slug}'.`,
      "model",
      "model_not_allowed",
    ),

  tokenRateLimited: (retryAfter: number, used: number, limit: number) =>
    new ApiError(
      429,
      "rate_limit_error",
      `Token rate limit exceeded (${used.toLocaleString()} of ${limit.toLocaleString()} tokens/min). ` +
        `Retry in ${retryAfter}s, or raise the limit at /dashboard/keys.`,
      undefined,
      "token_rate_limit_exceeded",
    ),

  // Mirrors OpenAI's content_filter semantics so existing client error handling
  // reacts correctly without special-casing us.
  contentFiltered: (detail?: string) =>
    new ApiError(
      400,
      "invalid_request_error",
      detail ??
        "This request was blocked by the content policy. Rephrase and try again.",
      undefined,
      "content_filter",
    ),

  rateLimited: (retryAfter: number) =>
    new ApiError(
      429,
      "rate_limit_error",
      `Rate limit exceeded. Retry in ${retryAfter}s.`,
      undefined,
      "rate_limit_exceeded",
    ),

  noVerifiedSender: () =>
    new ApiError(
      403,
      "invalid_request_error",
      "No verified sending identity on this account. Verify a domain at /dashboard/mail before sending.",
      "from",
      "no_verified_sender",
    ),

  senderNotVerified: (address: string, identities: string[]) =>
    new ApiError(
      403,
      "invalid_request_error",
      `'${address}' is not covered by a verified identity. Verified: ${identities.join(", ")}.`,
      "from",
      "sender_not_verified",
    ),

  productNotEnabled: (product: string) =>
    new ApiError(
      403,
      "permission_error",
      `The ${product} product is not enabled on this account. Enable it at /dashboard/settings.`,
      undefined,
      "product_not_enabled",
    ),

  productNotInScope: (product: string) =>
    new ApiError(
      403,
      "permission_error",
      `This API key is not scoped for ${product}. Create a key with ${product} access at /dashboard/keys.`,
      undefined,
      "product_not_in_scope",
    ),

  badRequest: (message: string, param?: string) =>
    new ApiError(400, "invalid_request_error", message, param),

  upstream: (message: string, status = 502) =>
    new ApiError(status, "api_error", message, undefined, "upstream_error"),
};
