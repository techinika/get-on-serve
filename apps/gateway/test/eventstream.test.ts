import { EventStreamDecoder } from "../src/bedrock/eventstream";

/**
 * Builds a real AWS event-stream frame so we can verify the decoder against
 * actual bytes rather than trusting the spec reading.
 */
function encodeFrame(headers: Record<string, string>, payload: unknown): Uint8Array {
  const enc = new TextEncoder();
  const payloadBytes = enc.encode(JSON.stringify(payload));

  const headerChunks: Uint8Array[] = [];
  for (const [name, value] of Object.entries(headers)) {
    const nameBytes = enc.encode(name);
    const valueBytes = enc.encode(value);
    const buf = new Uint8Array(1 + nameBytes.length + 1 + 2 + valueBytes.length);
    const view = new DataView(buf.buffer);
    let o = 0;
    view.setUint8(o, nameBytes.length); o += 1;
    buf.set(nameBytes, o); o += nameBytes.length;
    view.setUint8(o, 7); o += 1;                    // type 7 = string
    view.setUint16(o, valueBytes.length, false); o += 2;
    buf.set(valueBytes, o);
    headerChunks.push(buf);
  }

  const headersLen = headerChunks.reduce((n, c) => n + c.length, 0);
  const totalLen = 12 + headersLen + payloadBytes.length + 4;

  const frame = new Uint8Array(totalLen);
  const view = new DataView(frame.buffer);
  view.setUint32(0, totalLen, false);
  view.setUint32(4, headersLen, false);
  view.setUint32(8, 0, false);                      // prelude CRC (unverified)

  let offset = 12;
  for (const c of headerChunks) { frame.set(c, offset); offset += c.length; }
  frame.set(payloadBytes, offset); offset += payloadBytes.length;
  view.setUint32(offset, 0, false);                 // message CRC (unverified)

  return frame;
}

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) { console.log(`  PASS  ${name}`); }
  else { console.log(`  FAIL  ${name}`, detail ?? ""); failures++; }
}

// --- 1. single complete frame ------------------------------------------------
{
  const d = new EventStreamDecoder();
  const msgs = d.push(
    encodeFrame(
      { ":event-type": "contentBlockDelta", ":message-type": "event" },
      { delta: { text: "Hello" }, contentBlockIndex: 0 },
    ),
  );
  check("single frame decodes", msgs.length === 1, msgs.length);
  check("event type parsed", msgs[0]?.eventType === "contentBlockDelta", msgs[0]?.eventType);
  check("payload parsed", (msgs[0]?.body as any)?.delta?.text === "Hello", msgs[0]?.body);
}

// --- 2. several frames in one chunk -----------------------------------------
{
  const d = new EventStreamDecoder();
  const a = encodeFrame({ ":event-type": "messageStart" }, { role: "assistant" });
  const b = encodeFrame({ ":event-type": "contentBlockDelta" }, { delta: { text: "Hi" } });
  const c = encodeFrame({ ":event-type": "messageStop" }, { stopReason: "end_turn" });
  const joined = new Uint8Array(a.length + b.length + c.length);
  joined.set(a, 0); joined.set(b, a.length); joined.set(c, a.length + b.length);

  const msgs = d.push(joined);
  check("three frames in one chunk", msgs.length === 3, msgs.length);
  check("order preserved", msgs[2]?.eventType === "messageStop", msgs.map((m) => m.eventType));
}

// --- 3. frame split across chunk boundaries (the real-world case) ------------
{
  const d = new EventStreamDecoder();
  const frame = encodeFrame({ ":event-type": "contentBlockDelta" }, { delta: { text: "Split test" } });

  const first = d.push(frame.subarray(0, 7));        // mid-prelude
  check("partial prelude yields nothing", first.length === 0, first.length);

  const second = d.push(frame.subarray(7, frame.length - 3));
  check("partial body yields nothing", second.length === 0, second.length);

  const third = d.push(frame.subarray(frame.length - 3));
  check("completing bytes yield the frame", third.length === 1, third.length);
  check("split payload intact", (third[0]?.body as any)?.delta?.text === "Split test", third[0]?.body);
}

// --- 4. byte-at-a-time delivery ---------------------------------------------
{
  const d = new EventStreamDecoder();
  const frame = encodeFrame({ ":event-type": "metadata" }, { usage: { inputTokens: 12, outputTokens: 34, totalTokens: 46 } });
  let got: any[] = [];
  for (let i = 0; i < frame.length; i++) got = got.concat(d.push(frame.subarray(i, i + 1)));
  check("reassembles from 1-byte chunks", got.length === 1, got.length);
  check("usage payload intact", got[0]?.body?.usage?.totalTokens === 46, got[0]?.body);
}

// --- 5. exception frames ------------------------------------------------------
{
  const d = new EventStreamDecoder();
  const msgs = d.push(
    encodeFrame(
      { ":message-type": "exception", ":exception-type": "ThrottlingException" },
      { message: "Too many requests" },
    ),
  );
  check("exception detected", msgs[0]?.messageType === "exception", msgs[0]?.messageType);
  check("exception type surfaced", msgs[0]?.exceptionType === "ThrottlingException", msgs[0]?.exceptionType);
}

// --- 6. trailing partial frame is retained ----------------------------------
{
  const d = new EventStreamDecoder();
  const whole = encodeFrame({ ":event-type": "a" }, { n: 1 });
  const partial = encodeFrame({ ":event-type": "b" }, { n: 2 });
  const chunk = new Uint8Array(whole.length + 10);
  chunk.set(whole, 0);
  chunk.set(partial.subarray(0, 10), whole.length);

  const first = d.push(chunk);
  check("complete frame emitted, partial held", first.length === 1, first.length);

  const rest = d.push(partial.subarray(10));
  check("held partial completes later", rest.length === 1 && (rest[0]?.body as any)?.n === 2, rest);
}

console.log(failures === 0 ? "\nAll event-stream tests passed." : `\n${failures} test(s) FAILED.`);
if (failures > 0) process.exit(1);
