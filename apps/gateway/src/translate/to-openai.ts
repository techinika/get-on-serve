import type {
  ChatCompletion,
  ChatCompletionChunk,
  CompletionUsage,
  ToolCall,
} from "@serve/shared";
import type { ConverseResponse, ConverseUsage } from "../bedrock/client.js";
import type { EventStreamMessage } from "../bedrock/eventstream.js";
import { mapStopReason } from "./to-bedrock.js";

/** Bedrock -> OpenAI response translation. */

export function completionId(): string {
  return `chatcmpl-${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
}

export function mapUsage(usage: ConverseUsage | undefined): CompletionUsage {
  const input = usage?.inputTokens ?? 0;
  const output = usage?.outputTokens ?? 0;
  const cached = usage?.cacheReadInputTokens ?? 0;
  return {
    prompt_tokens: input,
    completion_tokens: output,
    total_tokens: usage?.totalTokens ?? input + output,
    ...(cached > 0 ? { prompt_tokens_details: { cached_tokens: cached } } : {}),
  };
}

export function toChatCompletion(
  res: ConverseResponse,
  modelSlug: string,
  id = completionId(),
): ChatCompletion {
  const blocks = res.output?.message?.content ?? [];

  // A single Converse response can interleave several text blocks; OpenAI
  // expects one flat string.
  const text = blocks
    .map((b) => b.text)
    .filter((t): t is string => typeof t === "string" && t.length > 0)
    .join("");

  const toolCalls: ToolCall[] = blocks
    .filter((b) => b.toolUse)
    .map((b) => ({
      id: b.toolUse!.toolUseId,
      type: "function" as const,
      function: {
        name: b.toolUse!.name,
        arguments: JSON.stringify(b.toolUse!.input ?? {}),
      },
    }));

  return {
    id,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: modelSlug,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          // OpenAI uses null (not "") for content when the turn is pure tool calls.
          content: text.length > 0 ? text : null,
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        },
        finish_reason: mapStopReason(res.stopReason),
      },
    ],
    usage: mapUsage(res.usage),
  };
}

/**
 * Stateful translator from the ConverseStream event sequence to OpenAI
 * `chat.completion.chunk` objects.
 *
 * The two protocols disagree on how tool calls stream. Converse sends a
 * `contentBlockStart` carrying the tool name and id, then streams the JSON
 * arguments as `toolUse.input` string fragments. OpenAI expects the name/id in
 * the first delta of a `tool_calls` entry, then argument fragments against the
 * same array index. This class holds that mapping.
 */
export class StreamTranslator {
  readonly id = completionId();
  private readonly created = Math.floor(Date.now() / 1000);
  /** Maps a Converse contentBlockIndex to an OpenAI tool_calls array index. */
  private toolIndexByBlock = new Map<number, number>();
  private nextToolIndex = 0;
  private sentRole = false;

  usage: ConverseUsage | undefined;
  stopReason: string | undefined;
  /** Accumulated text, used for response caching. */
  text = "";

  constructor(private readonly modelSlug: string) {}

  private chunk(
    delta: ChatCompletionChunk["choices"][0]["delta"],
    finish: ChatCompletionChunk["choices"][0]["finish_reason"] = null,
  ): ChatCompletionChunk {
    return {
      id: this.id,
      object: "chat.completion.chunk",
      created: this.created,
      model: this.modelSlug,
      choices: [{ index: 0, delta, finish_reason: finish }],
    };
  }

  /** Translates one Bedrock event into zero or more OpenAI chunks. */
  handle(event: EventStreamMessage): ChatCompletionChunk[] {
    const body = (event.body ?? {}) as Record<string, any>;
    const out: ChatCompletionChunk[] = [];

    switch (event.eventType) {
      case "messageStart":
        this.sentRole = true;
        out.push(this.chunk({ role: "assistant", content: "" }));
        break;

      case "contentBlockStart": {
        const toolUse = body.start?.toolUse;
        if (toolUse) {
          const blockIndex = body.contentBlockIndex ?? 0;
          const toolIndex = this.nextToolIndex++;
          this.toolIndexByBlock.set(blockIndex, toolIndex);
          out.push(
            this.chunk({
              tool_calls: [
                {
                  index: toolIndex,
                  id: toolUse.toolUseId,
                  type: "function",
                  function: { name: toolUse.name, arguments: "" },
                },
              ],
            }),
          );
        }
        break;
      }

      case "contentBlockDelta": {
        const delta = body.delta ?? {};
        const blockIndex = body.contentBlockIndex ?? 0;

        if (typeof delta.text === "string" && delta.text.length > 0) {
          if (!this.sentRole) {
            this.sentRole = true;
            out.push(this.chunk({ role: "assistant", content: "" }));
          }
          this.text += delta.text;
          out.push(this.chunk({ content: delta.text }));
        }

        if (delta.toolUse?.input !== undefined) {
          const toolIndex = this.toolIndexByBlock.get(blockIndex) ?? 0;
          out.push(
            this.chunk({
              tool_calls: [
                {
                  index: toolIndex,
                  function: {
                    // Bedrock sends this as a partial JSON string already.
                    arguments:
                      typeof delta.toolUse.input === "string"
                        ? delta.toolUse.input
                        : JSON.stringify(delta.toolUse.input),
                  },
                },
              ],
            }),
          );
        }

        // Extended thinking tokens are billed but are not part of the OpenAI
        // schema, so they are intentionally not emitted.
        break;
      }

      case "messageStop":
        this.stopReason = body.stopReason;
        out.push(this.chunk({}, mapStopReason(body.stopReason)));
        break;

      case "metadata":
        // Final frame: the only place token counts appear in a stream.
        if (body.usage) this.usage = body.usage as ConverseUsage;
        break;

      default:
        break;
    }

    return out;
  }

  /**
   * Terminal usage chunk, sent when the client asked for
   * `stream_options.include_usage`. OpenAI sends this with an empty choices
   * array after the final content chunk.
   */
  usageChunk(): ChatCompletionChunk {
    return {
      id: this.id,
      object: "chat.completion.chunk",
      created: this.created,
      model: this.modelSlug,
      choices: [],
      usage: mapUsage(this.usage),
    };
  }
}

const encoder = new TextEncoder();

export const sse = (data: unknown): Uint8Array =>
  encoder.encode(`data: ${JSON.stringify(data)}\n\n`);

export const sseDone = (): Uint8Array => encoder.encode("data: [DONE]\n\n");
