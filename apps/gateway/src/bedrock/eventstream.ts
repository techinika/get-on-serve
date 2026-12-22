/**
 * Parser for `application/vnd.amazon.eventstream`.
 *
 * Bedrock's ConverseStream does not return SSE — it returns AWS's binary
 * event-stream framing. The AWS JS SDK can decode this but does not run on
 * Workers (it needs Node streams), so we decode it ourselves.
 *
 * Wire format, all integers big-endian:
 *
 *   +------------------+------------------+-----------------+
 *   | total_len   (4B) | headers_len (4B) | prelude_crc (4B)|
 *   +------------------+------------------+-----------------+
 *   | headers (headers_len bytes)                           |
 *   +-------------------------------------------------------+
 *   | payload (total_len - headers_len - 16 bytes)           |
 *   +-------------------------------------------------------+
 *   | message_crc (4B)                                       |
 *   +-------------------------------------------------------+
 *
 * Each header is:
 *   name_len (1B) | name | value_type (1B) | value
 *
 * CRCs are not verified. The transport is TLS to AWS; a corrupted frame would
 * fail JSON.parse anyway, and running CRC32 over every chunk burns CPU time we
 * are billed for on Workers.
 */

export interface EventStreamMessage {
  headers: Record<string, string | number | boolean>;
  /** Decoded JSON payload. Bedrock always sends JSON bodies. */
  body: unknown;
  /** Convenience: value of the `:event-type` header. */
  eventType: string;
  /** Convenience: value of the `:message-type` header ("event" | "exception"). */
  messageType: string;
  /** Present when messageType === "exception". */
  exceptionType?: string;
}

const HEADER_VALUE = {
  BOOL_TRUE: 0,
  BOOL_FALSE: 1,
  BYTE: 2,
  SHORT: 3,
  INTEGER: 4,
  LONG: 5,
  BYTE_ARRAY: 6,
  STRING: 7,
  TIMESTAMP: 8,
  UUID: 9,
} as const;

const PRELUDE_BYTES = 12;
const CRC_BYTES = 4;

function parseHeaders(
  view: DataView,
  start: number,
  length: number,
): Record<string, string | number | boolean> {
  const headers: Record<string, string | number | boolean> = {};
  const decoder = new TextDecoder();
  let offset = start;
  const end = start + length;

  while (offset < end) {
    const nameLen = view.getUint8(offset);
    offset += 1;
    const name = decoder.decode(
      new Uint8Array(view.buffer, view.byteOffset + offset, nameLen),
    );
    offset += nameLen;

    const valueType = view.getUint8(offset);
    offset += 1;

    switch (valueType) {
      case HEADER_VALUE.BOOL_TRUE:
        headers[name] = true;
        break;
      case HEADER_VALUE.BOOL_FALSE:
        headers[name] = false;
        break;
      case HEADER_VALUE.BYTE:
        headers[name] = view.getInt8(offset);
        offset += 1;
        break;
      case HEADER_VALUE.SHORT:
        headers[name] = view.getInt16(offset, false);
        offset += 2;
        break;
      case HEADER_VALUE.INTEGER:
        headers[name] = view.getInt32(offset, false);
        offset += 4;
        break;
      case HEADER_VALUE.LONG:
      case HEADER_VALUE.TIMESTAMP:
        headers[name] = Number(view.getBigInt64(offset, false));
        offset += 8;
        break;
      case HEADER_VALUE.BYTE_ARRAY:
      case HEADER_VALUE.STRING: {
        const len = view.getUint16(offset, false);
        offset += 2;
        headers[name] = decoder.decode(
          new Uint8Array(view.buffer, view.byteOffset + offset, len),
        );
        offset += len;
        break;
      }
      case HEADER_VALUE.UUID:
        offset += 16;
        break;
      default:
        // Unknown header type: we cannot know its width, so we cannot safely
        // continue scanning this header block.
        return headers;
    }
  }

  return headers;
}

/**
 * Incremental decoder. Network chunks have no relationship to message
 * boundaries — a single message can span several chunks, and one chunk can
 * contain several messages plus a partial tail. This buffers until each frame
 * is complete.
 */
export class EventStreamDecoder {
  private buffer = new Uint8Array(0);

  push(chunk: Uint8Array): EventStreamMessage[] {
    // Concatenate the carry-over with the new chunk.
    const merged = new Uint8Array(this.buffer.length + chunk.length);
    merged.set(this.buffer, 0);
    merged.set(chunk, this.buffer.length);
    this.buffer = merged;

    const messages: EventStreamMessage[] = [];
    const decoder = new TextDecoder();

    while (this.buffer.length >= PRELUDE_BYTES) {
      const view = new DataView(
        this.buffer.buffer,
        this.buffer.byteOffset,
        this.buffer.byteLength,
      );
      const totalLen = view.getUint32(0, false);

      // Malformed length: drop the buffer rather than spin forever.
      if (totalLen < PRELUDE_BYTES + CRC_BYTES || totalLen > 64 * 1024 * 1024) {
        this.buffer = new Uint8Array(0);
        break;
      }

      // Frame not fully arrived yet — wait for more bytes.
      if (this.buffer.length < totalLen) break;

      const headersLen = view.getUint32(4, false);
      const payloadStart = PRELUDE_BYTES + headersLen;
      const payloadEnd = totalLen - CRC_BYTES;

      const headers = parseHeaders(view, PRELUDE_BYTES, headersLen);
      const payloadBytes = this.buffer.subarray(payloadStart, payloadEnd);

      let body: unknown = null;
      if (payloadBytes.length > 0) {
        const text = decoder.decode(payloadBytes);
        try {
          body = JSON.parse(text);
        } catch {
          body = text;
        }
      }

      const messageType = String(headers[":message-type"] ?? "event");
      messages.push({
        headers,
        body,
        eventType: String(headers[":event-type"] ?? ""),
        messageType,
        exceptionType:
          messageType === "exception"
            ? String(headers[":exception-type"] ?? "UnknownException")
            : undefined,
      });

      // Advance past the consumed frame.
      this.buffer = this.buffer.subarray(totalLen);
    }

    return messages;
  }
}

/**
 * Wraps a Bedrock response body in an async iterator of decoded messages.
 */
export async function* iterateEventStream(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<EventStreamMessage> {
  const reader = body.getReader();
  const decoder = new EventStreamDecoder();

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      for (const message of decoder.push(value)) {
        yield message;
      }
    }
  } finally {
    reader.releaseLock();
  }
}
