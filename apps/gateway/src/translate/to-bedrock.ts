import type {
  ChatCompletionRequest,
  ChatMessage,
  ContentPart,
  ToolDef,
} from "@serve/shared";
import type {
  ConverseContentBlock,
  ConverseMessage,
  ConverseRequest,
  ConverseToolSpec,
} from "../bedrock/client.js";
import { ApiError } from "../errors.js";

/**
 * OpenAI chat request -> Bedrock Converse request.
 *
 * Takes a `TranslationModel` rather than the full catalog ModelSpec, because the
 * authoritative model is resolved by `gw_authorize_request` and carries only
 * what is needed to build the call — no pricing. Nothing in translation should
 * be able to see a price.
 *
 * Three shape mismatches do most of the work here:
 *   1. OpenAI puts system prompts in `messages`; Converse has a separate
 *      top-level `system` field.
 *   2. OpenAI represents tool results as a `role: "tool"` message; Converse
 *      represents them as a `toolResult` content block inside a USER message.
 *   3. Converse rejects consecutive messages with the same role, while OpenAI
 *      permits them.
 */

const DATA_URL_RE = /^data:image\/(png|jpeg|jpg|gif|webp);base64,(.+)$/i;

function imageBlock(url: string): ConverseContentBlock {
  const match = DATA_URL_RE.exec(url.trim());
  if (!match) {
    // Bedrock cannot fetch remote URLs — it only accepts inline bytes. Telling
    // the caller exactly that is far more useful than a generic 400.
    throw new ApiError(
      400,
      "invalid_request_error",
      "Image inputs must be base64 data URLs (data:image/png;base64,...). " +
        "Bedrock does not fetch remote image URLs; download and inline the image first.",
      "image_url",
    );
  }
  const format = match[1]!.toLowerCase() === "jpg" ? "jpeg" : match[1]!.toLowerCase();
  return { image: { format, source: { bytes: match[2]! } } };
}

function partsToBlocks(content: string | ContentPart[] | null | undefined): ConverseContentBlock[] {
  if (content == null) return [];
  if (typeof content === "string") {
    return content.length > 0 ? [{ text: content }] : [];
  }

  const blocks: ConverseContentBlock[] = [];
  for (const part of content) {
    if (part.type === "text") {
      if (part.text.length > 0) blocks.push({ text: part.text });
    } else if (part.type === "image_url") {
      blocks.push(imageBlock(part.image_url.url));
    }
  }
  return blocks;
}

function toolsToConfig(
  tools: ToolDef[] | undefined,
  choice: ChatCompletionRequest["tool_choice"],
): ConverseRequest["toolConfig"] | undefined {
  if (!tools || tools.length === 0) return undefined;

  const specs: ConverseToolSpec[] = tools.map((t) => ({
    toolSpec: {
      name: t.function.name,
      description: t.function.description,
      // Converse requires a JSON Schema object; a tool with no parameters still
      // needs a valid empty-object schema or Bedrock rejects the request.
      inputSchema: {
        json: (t.function.parameters as Record<string, unknown>) ?? {
          type: "object",
          properties: {},
        },
      },
    },
  }));

  type ToolChoiceConfig = NonNullable<NonNullable<ConverseRequest["toolConfig"]>["toolChoice"]>;
  let toolChoice: ToolChoiceConfig | undefined;

  if (choice === "required") toolChoice = { any: {} };
  else if (choice === "auto") toolChoice = { auto: {} };
  else if (typeof choice === "object" && choice?.type === "function") {
    toolChoice = { tool: { name: choice.function.name } };
  }

  // `tool_choice: "none"` has no Converse equivalent. Dropping the tools
  // entirely is the faithful translation.
  if (choice === "none") return undefined;

  return toolChoice ? { tools: specs, toolChoice } : { tools: specs };
}

/** The subset of model metadata translation actually needs. */
export interface TranslationModel {
  slug: string;
  capabilities: string[];
  maxOutputTokens: number;
  /** True when Bedrock supports prompt caching for this model. */
  supportsPromptCache?: boolean;
}

/** Options that come from account/key configuration rather than the request. */
export interface TranslationOptions {
  /**
   * Insert a cache point after the system prompt. Bedrock then hashes the
   * system prefix and bills it at the cache-read rate on subsequent calls —
   * roughly a 90% saving on the repeated portion.
   */
  promptCache?: boolean;
  /** Server-side content filtering, applied by Bedrock. */
  guardrail?: { id: string; version: string };
}

export interface TranslatedRequest {
  body: ConverseRequest;
  /** Rough input size, for pre-flight balance checks only. */
  estimatedInputChars: number;
}

export function toConverse(
  req: ChatCompletionRequest,
  model: TranslationModel,
  opts: TranslationOptions = {},
): TranslatedRequest {
  const system: Array<{ text: string }> = [];
  const messages: ConverseMessage[] = [];
  let estimatedInputChars = 0;

  for (const msg of req.messages) {
    estimatedInputChars += JSON.stringify(msg.content ?? "").length;

    // `developer` is OpenAI's newer alias for `system`.
    if (msg.role === "system" || msg.role === "developer") {
      const text = typeof msg.content === "string" ? msg.content : partsToBlocks(msg.content).map((b) => b.text ?? "").join("\n");
      if (text) system.push({ text });
      continue;
    }

    if (msg.role === "tool") {
      if (!msg.tool_call_id) {
        throw new ApiError(400, "invalid_request_error", "Tool messages require tool_call_id", "tool_call_id");
      }
      const text = typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content ?? "");
      pushBlocks(messages, "user", [
        { toolResult: { toolUseId: msg.tool_call_id, content: [{ text }], status: "success" } },
      ]);
      continue;
    }

    if (msg.role === "assistant") {
      const blocks = partsToBlocks(msg.content);
      for (const call of msg.tool_calls ?? []) {
        let input: unknown = {};
        try {
          input = call.function.arguments ? JSON.parse(call.function.arguments) : {};
        } catch {
          // A model-authored arguments string that isn't valid JSON still has to
          // round-trip, so pass it through as a raw string.
          input = call.function.arguments;
        }
        blocks.push({ toolUse: { toolUseId: call.id, name: call.function.name, input } });
      }
      // Converse rejects empty content arrays outright.
      if (blocks.length > 0) pushBlocks(messages, "assistant", blocks);
      continue;
    }

    const blocks = partsToBlocks(msg.content);
    if (blocks.length > 0) pushBlocks(messages, "user", blocks);
  }

  if (messages.length === 0) {
    throw new ApiError(400, "invalid_request_error", "At least one user or assistant message is required", "messages");
  }

  // Converse requires the conversation to begin with a user turn.
  if (messages[0]!.role !== "user") {
    messages.unshift({ role: "user", content: [{ text: "Continue." }] });
  }

  const maxTokens = Math.min(
    req.max_completion_tokens ?? req.max_tokens ?? model.maxOutputTokens,
    model.maxOutputTokens,
  );

  const body: ConverseRequest = {
    messages,
    inferenceConfig: {
      maxTokens,
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      ...(req.top_p !== undefined ? { topP: req.top_p } : {}),
      ...(req.stop
        ? { stopSequences: Array.isArray(req.stop) ? req.stop : [req.stop] }
        : {}),
    },
  };

  if (system.length > 0 && model.capabilities.includes("system_prompt")) {
    /*
     * Prompt caching.
     *
     * The cache point goes AFTER the system blocks, marking the system prefix
     * as reusable. That is the highest-value placement: system prompts are the
     * part that repeats verbatim across requests in RAG and agent workloads,
     * while the user turn changes every time.
     *
     * Caching is only requested when the prefix is long enough to be worth it.
     * Bedrock enforces a minimum cacheable length (~1k tokens on Claude) and
     * rejects or ignores a cache point below it, and a cache WRITE costs more
     * than an ordinary input token — so caching a short prompt loses money.
     * ~4000 characters is a conservative stand-in for that threshold.
     */
    const systemChars = system.reduce((n, b) => n + b.text.length, 0);
    const worthCaching =
      opts.promptCache === true &&
      model.supportsPromptCache === true &&
      systemChars >= 4000;

    body.system = worthCaching
      ? [...system, { cachePoint: { type: "default" as const } }]
      : system;
  } else if (system.length > 0) {
    // Model has no system-prompt slot: prepend it to the first user turn rather
    // than silently discarding the instructions.
    const text = system.map((s) => s.text).join("\n\n");
    messages[0]!.content.unshift({ text: `${text}\n\n` });
  }

  if (opts.guardrail) {
    body.guardrailConfig = {
      guardrailIdentifier: opts.guardrail.id,
      guardrailVersion: opts.guardrail.version,
      // Filter streamed chunks too. `async` would let unfiltered text reach the
      // client before the verdict arrives, which defeats the purpose.
      streamProcessingMode: "sync",
      trace: "disabled",
    };
  }

  const toolConfig = toolsToConfig(req.tools, req.tool_choice);
  if (toolConfig) {
    if (!model.capabilities.includes("tools")) {
      throw new ApiError(
        400,
        "invalid_request_error",
        `Model ${model.slug} does not support tool calling. Try claude-haiku-4-5 or nova-pro.`,
        "tools",
      );
    }
    body.toolConfig = toolConfig;
  }

  // JSON mode is not a first-class Converse parameter. The portable approach
  // across every model family is an explicit system instruction.
  if (req.response_format?.type === "json_object" || req.response_format?.type === "json_schema") {
    const instruction =
      req.response_format.type === "json_schema"
        ? `You must respond with JSON matching this schema: ${JSON.stringify(
            (req.response_format as { json_schema?: unknown }).json_schema ?? {},
          )}`
        : "You must respond with a single valid JSON object and nothing else.";
    body.system = [...(body.system ?? []), { text: instruction }];
  }

  return { body, estimatedInputChars };
}

/**
 * Appends blocks, merging into the previous message when the role repeats.
 * Converse returns a ValidationException on consecutive same-role turns, which
 * OpenAI clients produce routinely (e.g. parallel tool results).
 */
function pushBlocks(
  messages: ConverseMessage[],
  role: "user" | "assistant",
  blocks: ConverseContentBlock[],
): void {
  const last = messages[messages.length - 1];
  if (last && last.role === role) {
    last.content.push(...blocks);
  } else {
    messages.push({ role, content: blocks });
  }
}

/** Bedrock stopReason -> OpenAI finish_reason. */
export function mapStopReason(
  reason: string | undefined,
): "stop" | "length" | "tool_calls" | "content_filter" | null {
  switch (reason) {
    case "end_turn":
    case "stop_sequence":
      return "stop";
    case "max_tokens":
      return "length";
    case "tool_use":
      return "tool_calls";
    case "content_filtered":
    case "guardrail_intervened":
      return "content_filter";
    default:
      return reason ? "stop" : null;
  }
}

export type { ChatMessage };
