import { AwsClient } from "aws4fetch";
import { iterateEventStream, type EventStreamMessage } from "./eventstream.js";

/**
 * Thin Bedrock Runtime client for Cloudflare Workers.
 *
 * The AWS JS SDK is unusable here (Node builtins, ~500KB), so we sign requests
 * with aws4fetch and hit the REST endpoints directly.
 *
 * Everything that can go through `Converse` does. Converse normalises request
 * and response shape across Anthropic, Amazon, Meta and Mistral, which means one
 * adapter instead of one per model family. `InvokeModel` is reserved for
 * embeddings, which Converse does not cover.
 */

export interface BedrockCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  region: string;
}

export class BedrockError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly awsCode?: string,
  ) {
    super(message);
    this.name = "BedrockError";
  }

  /** Errors worth retrying against a fallback model. */
  get isRetryable(): boolean {
    if (this.statusCode === 429) return true;
    if (this.statusCode >= 500) return true;
    return (
      this.awsCode === "ThrottlingException" ||
      this.awsCode === "ServiceUnavailableException" ||
      this.awsCode === "ModelNotReadyException" ||
      this.awsCode === "InternalServerException"
    );
  }
}

// ----------------------------------------------------------- Converse types

export interface ConverseContentBlock {
  text?: string;
  image?: { format: string; source: { bytes: string } };
  toolUse?: { toolUseId: string; name: string; input: unknown };
  toolResult?: {
    toolUseId: string;
    content: Array<{ text?: string; json?: unknown }>;
    status?: "success" | "error";
  };
  reasoningContent?: { reasoningText?: { text: string; signature?: string } };
  /**
   * Marks everything BEFORE this block as cacheable. Bedrock hashes the prefix
   * and reuses it on later requests, billing those tokens at the (much lower)
   * cache-read rate.
   */
  cachePoint?: { type: "default" };
}

export interface ConverseMessage {
  role: "user" | "assistant";
  content: ConverseContentBlock[];
}

export interface ConverseToolSpec {
  toolSpec: {
    name: string;
    description?: string;
    inputSchema: { json: Record<string, unknown> };
  };
}

/** A system block, or a cache marker placed after system content. */
export type ConverseSystemBlock = { text: string } | { cachePoint: { type: "default" } };

export interface ConverseRequest {
  messages: ConverseMessage[];
  system?: ConverseSystemBlock[];
  inferenceConfig?: {
    maxTokens?: number;
    temperature?: number;
    topP?: number;
    stopSequences?: string[];
  };
  toolConfig?: {
    tools: ConverseToolSpec[];
    toolChoice?: { auto?: {} } | { any?: {} } | { tool: { name: string } };
  };
  /**
   * Server-side content filtering. Applied by Bedrock before the model sees the
   * prompt and before output is returned, so it cannot be prompt-injected away.
   */
  guardrailConfig?: {
    guardrailIdentifier: string;
    guardrailVersion: string;
    /** "enabled" also filters streamed chunks; costs a little latency. */
    streamProcessingMode?: "sync" | "async";
    trace?: "enabled" | "disabled";
  };
  additionalModelRequestFields?: Record<string, unknown>;
}

export interface ConverseUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheReadInputTokens?: number;
  cacheWriteInputTokens?: number;
}

export interface ConverseResponse {
  output: { message: ConverseMessage };
  stopReason: string;
  usage: ConverseUsage;
  metrics?: { latencyMs: number };
}

// ---------------------------------------------------------------- the client

export class BedrockClient {
  private readonly aws: AwsClient;
  private readonly region: string;

  constructor(creds: BedrockCredentials) {
    this.aws = new AwsClient({
      accessKeyId: creds.accessKeyId,
      secretAccessKey: creds.secretAccessKey,
      sessionToken: creds.sessionToken,
      service: "bedrock",
      region: creds.region,
    });
    this.region = creds.region;
  }

  private url(modelId: string, action: string): string {
    // Model ids contain `:` and `.` which must be percent-encoded in the path,
    // e.g. `us.anthropic.claude-sonnet-4-5-20250929-v1:0`.
    return `https://bedrock-runtime.${this.region}.amazonaws.com/model/${encodeURIComponent(
      modelId,
    )}/${action}`;
  }

  private async raise(res: Response): Promise<never> {
    const text = await res.text().catch(() => "");
    let message = text || res.statusText;
    let code: string | undefined;

    try {
      const parsed = JSON.parse(text) as { message?: string; Message?: string; __type?: string };
      message = parsed.message ?? parsed.Message ?? message;
      code = parsed.__type?.split("#").pop();
    } catch {
      /* non-JSON error body; use the raw text */
    }

    // AWS puts the exception name in a header for some error shapes.
    code ??= res.headers.get("x-amzn-errortype")?.split(":")[0] ?? undefined;

    throw new BedrockError(message, res.status, code);
  }

  /** Non-streaming completion. */
  async converse(
    modelId: string,
    body: ConverseRequest,
    signal?: AbortSignal,
  ): Promise<ConverseResponse> {
    const res = await this.aws.fetch(this.url(modelId, "converse"), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
      signal,
    });

    if (!res.ok) await this.raise(res);
    return (await res.json()) as ConverseResponse;
  }

  /**
   * Streaming completion. Yields decoded event-stream messages.
   *
   * Note the response body is consumed lazily, so the caller must fully drain
   * or cancel the generator to avoid leaking the upstream connection.
   */
  async *converseStream(
    modelId: string,
    body: ConverseRequest,
    signal?: AbortSignal,
  ): AsyncGenerator<EventStreamMessage> {
    const res = await this.aws.fetch(this.url(modelId, "converse-stream"), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/vnd.amazon.eventstream",
      },
      body: JSON.stringify(body),
      signal,
    });

    if (!res.ok) await this.raise(res);
    if (!res.body) throw new BedrockError("Empty stream from Bedrock", 502);

    for await (const message of iterateEventStream(res.body)) {
      // Bedrock reports mid-stream failures as exception frames rather than by
      // breaking the HTTP response, so surface them as real errors.
      if (message.messageType === "exception") {
        const payload = message.body as { message?: string } | null;
        const code = message.exceptionType ?? "InternalServerException";
        const status = code === "ThrottlingException" ? 429 : 502;
        throw new BedrockError(payload?.message ?? code, status, code);
      }
      yield message;
    }
  }

  /** Raw InvokeModel, used for embeddings. */
  async invoke<T>(modelId: string, body: unknown, signal?: AbortSignal): Promise<T> {
    const res = await this.aws.fetch(this.url(modelId, "invoke"), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
      signal,
    });

    if (!res.ok) await this.raise(res);
    return (await res.json()) as T;
  }
}
