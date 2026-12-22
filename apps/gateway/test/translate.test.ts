import { priceRequest, upstreamCost, retailCard, maxPossibleCost } from "../../../packages/shared/src/pricing";
import { recommend, detectTasks } from "../../../packages/shared/src/recommend";
import { getModel } from "../../../packages/shared/src/catalog";
import { toConverse, mapStopReason } from "../src/translate/to-bedrock";
import { StreamTranslator, toChatCompletion } from "../src/translate/to-openai";
import type { ChatCompletionRequest } from "../../../packages/shared/src/openai";
import type { ConverseSystemBlock } from "../src/bedrock/client";
import { parseAutoModel } from "../src/router";
import { isFromAllowed, extractAddress } from "../src/ses/client";

/** `system` is a union of text blocks and cache markers; narrow before reading. */
const systemText = (b: ConverseSystemBlock | undefined): string | undefined =>
  b && "text" in b ? b.text : undefined;

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) console.log(`  PASS  ${name}`);
  else { console.log(`  FAIL  ${name}`, JSON.stringify(detail) ?? ""); failures++; }
}

// Reference models for the arithmetic below. Sonnet 4.5 is 3.00/15.00 per 1M
// and Nova Micro is 0.035/0.14, matching the figures asserted in the SQL suite
// so the two implementations stay in lockstep.
const sonnet = getModel("claude-sonnet-4-5")!;
const cheap = getModel("nova-micro")!;

console.log("\n-- pricing --");
{
  // 1000 in / 500 out on Sonnet: 1000*3 + 500*15 = 3000 + 7500 = 10500 micro-USD
  const up = upstreamCost({ inputTokens: 1000, outputTokens: 500 }, sonnet);
  check("upstream cost exact", up === 10500, up);

  const priced = priceRequest({ inputTokens: 1000, outputTokens: 500 }, sonnet, {
    markup: 1.2, minBillableMicroUsd: 1000,
  });
  check("markup applied", priced.billedMicroUsd === 12600, priced);
  check("margin positive", priced.marginMicroUsd === 2100, priced);

  // Tiny Nova Micro call must still hit the floor, not round to zero.
  const tiny = priceRequest({ inputTokens: 10, outputTokens: 5 }, cheap, {
    markup: 1.2, minBillableMicroUsd: 1000,
  });
  check("minimum billable enforced", tiny.billedMicroUsd === 1000, tiny);
  check("floor beats raw cost", tiny.marginMicroUsd > 0, tiny);

  // Sonnet 4.5 has prompt-cache pricing: read = 0.1x input, write = 1.25x.
  // These mirror the SQL suite exactly, so a divergence between the TypeScript
  // estimator and the database billing authority fails one of the two.
  const cacheRead = upstreamCost({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 1000 }, sonnet);
  check("cache read billed at cache rate", cacheRead === 300, cacheRead);

  const cacheWrite = upstreamCost({ inputTokens: 0, outputTokens: 0, cacheWriteTokens: 1000 }, sonnet);
  check("cache write costs a premium", cacheWrite === 3750, cacheWrite);

  const retail = retailCard(sonnet, { markup: 1.2, minBillableMicroUsd: 1000 });
  check("retail input price", retail.inputPer1M === 3.6, retail);

  // Worst case must assume full max_tokens, not actual output.
  const worst = maxPossibleCost(100, 8192, sonnet, { markup: 1.2, minBillableMicroUsd: 1000 });
  check("worst case uses max output", worst > 100_000, worst);
}

console.log("\n-- recommender --");
{
  const tasks = detectTasks("I want to build a customer support chatbot");
  check("detects chat task", tasks.includes("chat"), tasks);

  const cheapPicks = recommend("classify millions of support tickets as cheaply as possible");
  check("cheap request returns results", cheapPicks.length > 0, cheapPicks.length);
  check("cheap request favours low cost",
    cheapPicks[0]!.model.inputPer1M <= 0.5, cheapPicks[0]!.model.slug);

  const best = recommend("I need the smartest model for very hard reasoning problems");
  check("quality request favours intelligence",
    best[0]!.model.intelligence === 5, best[0]!.model.slug);

  const vision = recommend("extract data from scanned invoice images");
  check("vision request only returns vision models",
    vision.every((r) => r.model.capabilities.includes("vision")),
    vision.map((r) => r.model.slug));

  const embed = recommend("semantic search over my document corpus", { needsEmbedding: true });
  check("embedding request returns embedding models",
    embed.every((r) => r.model.modality === "embedding"), embed.map((r) => r.model.slug));
}

console.log("\n-- openai -> converse --");
{
  const req: ChatCompletionRequest = {
    model: "claude-sonnet-4-5",
    messages: [
      { role: "system", content: "You are terse." },
      { role: "user", content: "Hello" },
    ],
    max_tokens: 100,
    temperature: 0.5,
  };
  const { body } = toConverse(req, sonnet);
  check("system hoisted out of messages", systemText(body.system?.[0]) === "You are terse.", body.system);
  check("only user message remains", body.messages.length === 1, body.messages);
  check("maxTokens mapped", body.inferenceConfig?.maxTokens === 100, body.inferenceConfig);
  check("temperature mapped", body.inferenceConfig?.temperature === 0.5, body.inferenceConfig);
}
{
  // Consecutive same-role messages must be merged; Converse rejects them.
  const { body } = toConverse({
    model: "x",
    messages: [
      { role: "user", content: "one" },
      { role: "user", content: "two" },
    ],
  }, sonnet);
  check("same-role turns merged", body.messages.length === 1, body.messages);
  check("merged content preserved", body.messages[0]!.content.length === 2, body.messages[0]);
}
{
  // max_tokens above the model ceiling must be clamped, not forwarded.
  const { body } = toConverse({
    model: "x", messages: [{ role: "user", content: "hi" }], max_tokens: 999999,
  }, cheap);
  check("max_tokens clamped to model limit",
    body.inferenceConfig?.maxTokens === cheap.maxOutputTokens, body.inferenceConfig);
}
{
  // Tool round-trip: assistant tool_call then tool result.
  const { body } = toConverse({
    model: "x",
    messages: [
      { role: "user", content: "weather?" },
      { role: "assistant", content: null, tool_calls: [
        { id: "t1", type: "function", function: { name: "get_weather", arguments: '{"city":"Nairobi"}' } },
      ]},
      { role: "tool", tool_call_id: "t1", content: "22C" },
    ],
    tools: [{ type: "function", function: { name: "get_weather", parameters: { type: "object", properties: {} } } }],
  }, sonnet);
  check("toolUse block emitted", !!body.messages[1]?.content[0]?.toolUse, body.messages[1]);
  check("toolResult becomes user turn", !!body.messages[2]?.content[0]?.toolResult, body.messages[2]);
  check("toolConfig present", body.toolConfig?.tools.length === 1, body.toolConfig);
}
{
  // Requesting tools on a model without tool support must fail loudly.
  let threw = false;
  try {
    toConverse({
      model: "x", messages: [{ role: "user", content: "hi" }],
      tools: [{ type: "function", function: { name: "f" } }],
      // DeepSeek-R1 is a reasoning model with no tool-calling support, so
      // requesting tools must fail loudly rather than silently dropping them.
    }, getModel("deepseek-r1")!);
  } catch { threw = true; }
  check("tools on unsupported model rejected", threw);
}
{
  // Remote image URLs must be rejected with a clear message, since Bedrock
  // cannot fetch them.
  let threw = false;
  try {
    toConverse({
      model: "x",
      messages: [{ role: "user", content: [
        { type: "image_url", image_url: { url: "https://example.com/cat.png" } },
      ]}],
    }, sonnet);
  } catch { threw = true; }
  check("remote image url rejected", threw);

  const { body } = toConverse({
    model: "x",
    messages: [{ role: "user", content: [
      { type: "text", text: "what is this" },
      { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
    ]}],
  }, sonnet);
  check("base64 image accepted", body.messages[0]!.content[1]?.image?.format === "png", body.messages[0]);
}

console.log("\n-- mail sender identity --");
{
  check("extracts address from display name",
    extractAddress("Serve Support <help@example.com>") === "help@example.com");
  check("passes through a bare address",
    extractAddress("help@example.com") === "help@example.com");

  // A domain identity authorises every address at that domain.
  check("domain identity allows any local part",
    isFromAllowed("anything@example.com", ["example.com"]));
  check("domain identity allows subdomains",
    isFromAllowed("no-reply@mail.example.com", ["example.com"]));
  check("domain identity with display name",
    isFromAllowed("Serve <hi@example.com>", ["example.com"]));

  // This is the control that stops one tenant sending as another's domain.
  check("rejects an unrelated domain",
    !isFromAllowed("spoof@evil.com", ["example.com"]));
  // Suffix matching must not be naive: notexample.com is NOT example.com.
  check("rejects a domain that merely ends with the identity",
    !isFromAllowed("spoof@notexample.com", ["example.com"]));

  // An email identity authorises exactly that address, nothing else.
  check("email identity allows the exact address",
    isFromAllowed("noreply@example.com", ["noreply@example.com"]));
  check("email identity rejects a sibling address",
    !isFromAllowed("other@example.com", ["noreply@example.com"]));

  check("no identities means nothing is allowed",
    !isFromAllowed("hi@example.com", []));
  check("rejects a malformed from address",
    !isFromAllowed("not-an-email", ["example.com"]));
}

console.log("\n-- auto router --");
{
  check("auto -> balanced",          parseAutoModel("auto") === "balanced");
  check("auto:cheap recognised",     parseAutoModel("auto:cheap") === "cheap");
  check("auto:quality recognised",   parseAutoModel("auto:quality") === "quality");
  check("auto:balanced recognised",  parseAutoModel("auto:balanced") === "balanced");
  check("case-insensitive",          parseAutoModel("AUTO:Cheap") === "cheap");
  // A real slug must never be mistaken for a routing directive.
  check("real slug not treated as auto", parseAutoModel("claude-sonnet-4-5") === null);
  check("unknown tier rejected",     parseAutoModel("auto:fastest") === null);
  check("prefix lookalike rejected", parseAutoModel("autopilot") === null);
}

console.log("\n-- prompt caching --");
{
  const cacheable = { ...sonnet, supportsPromptCache: true };
  const longSystem = "You are a careful assistant. ".repeat(200); // ~5800 chars
  const shortSystem = "Be terse.";

  // Long, reusable prefix on a supported model: cache it.
  const a = toConverse({
    model: "x",
    messages: [{ role: "system", content: longSystem }, { role: "user", content: "hi" }],
  }, cacheable, { promptCache: true });
  const last = a.body.system?.[a.body.system.length - 1];
  check("cache point appended for long system prompt",
    !!last && "cachePoint" in last, a.body.system?.length);

  // Short prefix: a cache WRITE costs more than plain input, so caching it loses
  // money. Must be skipped.
  const b = toConverse({
    model: "x",
    messages: [{ role: "system", content: shortSystem }, { role: "user", content: "hi" }],
  }, cacheable, { promptCache: true });
  check("short system prompt not cached",
    !b.body.system?.some((x) => "cachePoint" in x), b.body.system);

  // Account opted out.
  const c = toConverse({
    model: "x",
    messages: [{ role: "system", content: longSystem }, { role: "user", content: "hi" }],
  }, cacheable, { promptCache: false });
  check("caching respects account opt-out",
    !c.body.system?.some((x) => "cachePoint" in x), c.body.system);

  // Model cannot cache: never send a cache point, Bedrock would reject it.
  const d = toConverse({
    model: "x",
    messages: [{ role: "system", content: longSystem }, { role: "user", content: "hi" }],
  }, { ...sonnet, supportsPromptCache: false }, { promptCache: true });
  check("no cache point for unsupported model",
    !d.body.system?.some((x) => "cachePoint" in x), d.body.system);

  // The system text itself must survive untouched alongside the marker.
  check("system text preserved with cache point",
    systemText(a.body.system?.[0])?.startsWith("You are a careful assistant.") === true, true);
}

console.log("\n-- guardrails --");
{
  const withGuard = toConverse({
    model: "x", messages: [{ role: "user", content: "hi" }],
  }, sonnet, { guardrail: { id: "gr-abc123", version: "1" } });

  check("guardrail id forwarded",
    withGuard.body.guardrailConfig?.guardrailIdentifier === "gr-abc123",
    withGuard.body.guardrailConfig);
  check("guardrail version forwarded",
    withGuard.body.guardrailConfig?.guardrailVersion === "1",
    withGuard.body.guardrailConfig);
  // async would let unfiltered text reach the client before the verdict lands.
  check("streaming filtered synchronously",
    withGuard.body.guardrailConfig?.streamProcessingMode === "sync",
    withGuard.body.guardrailConfig);

  const without = toConverse({
    model: "x", messages: [{ role: "user", content: "hi" }],
  }, sonnet, {});
  check("no guardrail config when unset",
    without.body.guardrailConfig === undefined, without.body.guardrailConfig);
}

console.log("\n-- converse -> openai --");
{
  const completion = toChatCompletion({
    output: { message: { role: "assistant", content: [{ text: "Hi there" }] } },
    stopReason: "end_turn",
    usage: { inputTokens: 10, outputTokens: 3, totalTokens: 13 },
  }, "claude-sonnet-4-5");
  check("content mapped", completion.choices[0]!.message.content === "Hi there", completion);
  check("finish_reason mapped", completion.choices[0]!.finish_reason === "stop", completion);
  check("usage mapped", completion.usage.total_tokens === 13, completion.usage);
  check("object field correct", completion.object === "chat.completion", completion.object);

  check("max_tokens -> length", mapStopReason("max_tokens") === "length");
  check("tool_use -> tool_calls", mapStopReason("tool_use") === "tool_calls");
  check("content_filtered -> content_filter", mapStopReason("content_filtered") === "content_filter");
  check("guardrail_intervened -> content_filter",
    mapStopReason("guardrail_intervened") === "content_filter");
}
{
  // Pure tool-call turns must report null content, like OpenAI does.
  const completion = toChatCompletion({
    output: { message: { role: "assistant", content: [
      { toolUse: { toolUseId: "t1", name: "f", input: { a: 1 } } },
    ]}},
    stopReason: "tool_use",
    usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 },
  }, "m");
  check("tool-only turn has null content", completion.choices[0]!.message.content === null, completion);
  check("tool_calls serialised", completion.choices[0]!.message.tool_calls?.[0]?.function.arguments === '{"a":1}', completion.choices[0]!.message.tool_calls);
}

console.log("\n-- stream translation --");
{
  const t = new StreamTranslator("claude-sonnet-4-5");
  const ev = (eventType: string, body: unknown) => ({ headers: {}, body, eventType, messageType: "event" });

  const start = t.handle(ev("messageStart", { role: "assistant" }));
  check("messageStart emits role chunk", start[0]?.choices[0]?.delta.role === "assistant", start);

  const d1 = t.handle(ev("contentBlockDelta", { delta: { text: "Hel" }, contentBlockIndex: 0 }));
  const d2 = t.handle(ev("contentBlockDelta", { delta: { text: "lo" }, contentBlockIndex: 0 }));
  check("text deltas forwarded", d1[0]?.choices[0]?.delta.content === "Hel" && d2[0]?.choices[0]?.delta.content === "lo", [d1, d2]);
  check("text accumulated for caching", t.text === "Hello", t.text);

  const stop = t.handle(ev("messageStop", { stopReason: "end_turn" }));
  check("messageStop sets finish_reason", stop[0]?.choices[0]?.finish_reason === "stop", stop);

  t.handle(ev("metadata", { usage: { inputTokens: 7, outputTokens: 2, totalTokens: 9 } }));
  check("metadata captures usage", t.usage?.totalTokens === 9, t.usage);
  check("usage chunk has empty choices", t.usageChunk().choices.length === 0, t.usageChunk());
  check("usage chunk carries totals", t.usageChunk().usage?.total_tokens === 9, t.usageChunk().usage);

  // All chunks in a stream must share one id.
  check("stable completion id", start[0]!.id === stop[0]!.id, [start[0]!.id, stop[0]!.id]);
}
{
  // Streaming tool calls: Converse block index -> OpenAI tool_calls index.
  const t = new StreamTranslator("m");
  const ev = (eventType: string, body: unknown) => ({ headers: {}, body, eventType, messageType: "event" });

  const s = t.handle(ev("contentBlockStart", {
    start: { toolUse: { toolUseId: "t1", name: "get_weather" } }, contentBlockIndex: 1,
  }));
  check("tool start emits name and id",
    s[0]?.choices[0]?.delta.tool_calls?.[0]?.function?.name === "get_weather", s);
  check("tool index starts at 0",
    s[0]?.choices[0]?.delta.tool_calls?.[0]?.index === 0, s);

  const a = t.handle(ev("contentBlockDelta", {
    delta: { toolUse: { input: '{"city"' } }, contentBlockIndex: 1,
  }));
  check("tool args streamed against same index",
    a[0]?.choices[0]?.delta.tool_calls?.[0]?.index === 0 &&
    a[0]?.choices[0]?.delta.tool_calls?.[0]?.function?.arguments === '{"city"', a);
}

console.log(failures === 0 ? "\nAll translation tests passed." : `\n${failures} test(s) FAILED.`);
if (failures > 0) process.exit(1);
