import Link from "next/link";
import { getPricedModels } from "@/lib/pricing";
import { Logo } from "@/components/Logo";

export const revalidate = 300;

/**
 * API reference.
 *
 * A single page rather than a docs framework: the surface is five endpoints and
 * three extensions. Pulling in a documentation site generator would add a build
 * step and a dependency to maintain for content that fits on one screen, and
 * splitting it across pages makes it harder to search with ctrl-F.
 *
 * The model table is generated from the live catalog, so it cannot drift out of
 * date the way hand-written docs always do.
 */

const GATEWAY =
  process.env.NEXT_PUBLIC_GATEWAY_URL ?? "https://api.example.com";

function Code({ children }: { children: string }) {
  return (
    <pre className="overflow-x-auto rounded-xl border border-border bg-surface p-4 text-xs leading-relaxed">
      <code>{children}</code>
    </pre>
  );
}

function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className="scroll-mt-20 pb-12">
      <h2 className="pb-3 text-xl font-semibold">{title}</h2>
      <div className="space-y-3 text-sm text-muted">{children}</div>
    </section>
  );
}

export default async function DocsPage() {
  const { models } = await getPricedModels();
  const chat = models.filter((m) => m.modality === "text");
  const embed = models.filter((m) => m.modality === "embedding");

  return (
    <main className="mx-auto max-w-3xl px-6 py-12">
      <header className="flex items-center justify-between pb-12">
        <Link href="/" aria-label="Serve home"><Logo /></Link>
        <nav className="flex gap-5 text-sm text-muted">
          <Link href="/dashboard" className="hover:text-zinc-100">Dashboard</Link>
          <Link href="/login" className="hover:text-zinc-100">Sign in</Link>
        </nav>
      </header>

      <h1 className="text-3xl font-semibold tracking-tight">API reference</h1>
      <p className="pt-2 pb-10 text-muted">
        Serve implements the OpenAI chat and embeddings API. Any client that
        speaks that protocol works by changing the base URL.
      </p>

      <nav className="card mb-12">
        <p className="label">On this page</p>
        <ul className="grid gap-1.5 text-sm sm:grid-cols-2">
          {[
            ["quickstart", "Quickstart"],
            ["auth", "Authentication"],
            ["chat", "Chat completions"],
            ["streaming", "Streaming"],
            ["tools", "Tool calling"],
            ["vision", "Images"],
            ["embeddings", "Embeddings"],
            ["auto", "Automatic model selection"],
            ["fallbacks", "Fallbacks"],
            ["caching", "Caching"],
            ["models", "Models & pricing"],
            ["limits", "Rate limits"],
            ["mail", "Transactional email"],
            ["errors", "Errors"],
          ].map(([id, label]) => (
            <li key={id}>
              <a href={`#${id}`} className="hover:text-zinc-100">{label}</a>
            </li>
          ))}
        </ul>
      </nav>

      <Section id="quickstart" title="Quickstart">
        <p>Point any OpenAI SDK at Serve. That is the whole integration.</p>
        <Code>{`from openai import OpenAI

client = OpenAI(
    api_key="sk_live_your_key",
    base_url="${GATEWAY}/v1",
)

response = client.chat.completions.create(
    model="claude-haiku-4-5",
    messages=[{"role": "user", "content": "Hello"}],
)
print(response.choices[0].message.content)`}</Code>
      </Section>

      <Section id="auth" title="Authentication">
        <p>
          Send your key as a bearer token. <code>x-api-key</code> is also
          accepted for clients that prefer it.
        </p>
        <Code>{`Authorization: Bearer sk_live_your_key`}</Code>
        <p>
          Check a key and its balance without spending anything:
        </p>
        <Code>{`curl ${GATEWAY}/v1/key -H "Authorization: Bearer sk_live_your_key"`}</Code>
        <p>
          Keys are stored only as a hash. The full value is shown once at
          creation and cannot be recovered — if you lose it, revoke and reissue.
        </p>
      </Section>

      <Section id="chat" title="Chat completions">
        <p>
          <code className="text-zinc-300">POST /v1/chat/completions</code>
        </p>
        <p>
          Supports <code>messages</code>, <code>max_tokens</code>,{" "}
          <code>temperature</code>, <code>top_p</code>, <code>stop</code>,{" "}
          <code>stream</code>, <code>tools</code>, <code>tool_choice</code> and{" "}
          <code>response_format</code>.
        </p>
        <Code>{`curl ${GATEWAY}/v1/chat/completions \\
  -H "Authorization: Bearer sk_live_your_key" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "claude-sonnet-4-5",
    "messages": [{"role": "user", "content": "Write a haiku"}],
    "max_tokens": 100
  }'`}</Code>
      </Section>

      <Section id="streaming" title="Streaming">
        <p>
          Set <code>stream: true</code> for server-sent events. Add{" "}
          <code>stream_options.include_usage</code> to receive a final chunk
          carrying token counts.
        </p>
        <Code>{`const stream = await client.chat.completions.create({
  model: "claude-haiku-4-5",
  messages: [{ role: "user", content: "Count to ten" }],
  stream: true,
  stream_options: { include_usage: true },
});

for await (const chunk of stream) {
  process.stdout.write(chunk.choices[0]?.delta?.content ?? "");
}`}</Code>
      </Section>

      <Section id="tools" title="Tool calling">
        <p>
          Standard OpenAI tool calling. Models without tool support reject the
          request rather than ignoring the tools silently — check the{" "}
          <code>tools</code> capability in <code>/v1/models</code>.
        </p>
        <Code>{`{
  "model": "claude-sonnet-4-5",
  "messages": [{"role": "user", "content": "Weather in Nairobi?"}],
  "tools": [{
    "type": "function",
    "function": {
      "name": "get_weather",
      "parameters": {
        "type": "object",
        "properties": {"city": {"type": "string"}},
        "required": ["city"]
      }
    }
  }]
}`}</Code>
      </Section>

      <Section id="vision" title="Images">
        <p>
          Images must be base64 data URLs. Remote URLs are rejected with a clear
          error because the upstream cannot fetch them — download and inline the
          bytes first.
        </p>
        <Code>{`{
  "model": "nova-micro",
  "messages": [{
    "role": "user",
    "content": [
      {"type": "text", "text": "What is in this image?"},
      {"type": "image_url",
       "image_url": {"url": "data:image/png;base64,iVBORw0KG..."}}
    ]
  }]
}`}</Code>
      </Section>

      <Section id="embeddings" title="Embeddings">
        <p>
          <code className="text-zinc-300">POST /v1/embeddings</code> — up to 96
          inputs per request.
        </p>
        <Code>{`{
  "model": "titan-embed-v2",
  "input": ["first document", "second document"],
  "input_type": "search_document"
}`}</Code>
        <p>
          <code>input_type</code> is Cohere-specific and materially affects
          retrieval quality: use <code>search_document</code> when indexing and{" "}
          <code>search_query</code> when searching.
        </p>
      </Section>

      <Section id="auto" title="Automatic model selection">
        <p>
          Pass <code>auto</code> as the model and Serve picks one from your
          prompt. Useful when most traffic is simple but some of it is not.
        </p>
        <Code>{`{"model": "auto",         "messages": [...]}   // best value
{"model": "auto:cheap",   "messages": [...]}   // lowest cost that fits
{"model": "auto:quality", "messages": [...]}   // most capable`}</Code>
        <p>
          The response includes <code>x-model-selected</code> and{" "}
          <code>x-model-reason</code> headers so you can see what ran. Selection
          respects your key&apos;s model allowlist.
        </p>
      </Section>

      <Section id="fallbacks" title="Fallbacks">
        <p>
          Supply alternates and Serve reroutes around throttling and capacity
          errors before your request fails. Only transient failures trigger a
          retry — a malformed request fails immediately rather than being
          replayed against every model.
        </p>
        <Code>{`{
  "model": "claude-sonnet-4-5",
  "fallbacks": ["claude-haiku-4-5", "mistral-large-2"],
  "messages": [...]
}`}</Code>
        <p>
          A served fallback is reported in <code>x-fallback-model</code>. Once a
          stream has started we do not switch models — the client already holds
          a partial message.
        </p>
      </Section>

      <Section id="caching" title="Caching">
        <p>
          <strong className="text-zinc-200">Response cache.</strong> Set{" "}
          <code>cache: true</code> and identical requests are served from the
          edge. A hit is billed at zero — it never reaches the model, so the
          whole saving is passed on. Only exact matches are served.
        </p>
        <Code>{`{"model": "claude-haiku-4-5", "messages": [...], "cache": true}`}</Code>
        <p>
          <strong className="text-zinc-200">Prompt caching.</strong> Enabled per
          account, applied automatically to long system prompts on supported
          models. The repeated prefix bills at roughly a tenth of the input rate.
          Short prompts are deliberately not cached, because a cache write costs
          more than ordinary input.
        </p>
      </Section>

      <Section id="models" title="Models & pricing">
        <p>USD per million tokens. These are final — nothing is added at request time.</p>
        <div className="overflow-hidden rounded-xl border border-border">
          <table className="w-full text-xs">
            <thead className="bg-zinc-900/60 text-left uppercase tracking-wide text-muted">
              <tr>
                <th className="px-3 py-2 font-medium">Model</th>
                <th className="px-3 py-2 font-medium">Context</th>
                <th className="px-3 py-2 text-right font-medium">In</th>
                <th className="px-3 py-2 text-right font-medium">Out</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {chat.map((m) => (
                <tr key={m.slug}>
                  <td className="px-3 py-2">
                    <code>{m.slug}</code>
                    {m.capabilities.includes("tools") && (
                      <span className="ml-1.5 text-[10px] text-muted">tools</span>
                    )}
                    {m.capabilities.includes("vision") && (
                      <span className="ml-1.5 text-[10px] text-muted">vision</span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-muted">
                    {(m.contextWindow / 1000).toFixed(0)}K
                  </td>
                  <td className="px-3 py-2 text-right font-mono">${m.inputPer1M.toFixed(3)}</td>
                  <td className="px-3 py-2 text-right font-mono">${m.outputPer1M.toFixed(3)}</td>
                </tr>
              ))}
              {embed.map((m) => (
                <tr key={m.slug}>
                  <td className="px-3 py-2">
                    <code>{m.slug}</code>
                    <span className="ml-1.5 text-[10px] text-muted">embedding</span>
                  </td>
                  <td className="px-3 py-2 text-muted">
                    {(m.contextWindow / 1000).toFixed(1)}K
                  </td>
                  <td className="px-3 py-2 text-right font-mono">${m.inputPer1M.toFixed(3)}</td>
                  <td className="px-3 py-2 text-right text-muted">—</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          <code>GET /v1/models</code> returns the same list as JSON, with
          capabilities and live pricing.
        </p>
      </Section>

      <Section id="limits" title="Rate limits">
        <p>
          Two limits apply per key: requests per minute and tokens per minute.
          The token limit exists because upstream capacity is allocated in
          tokens — without it one large-context caller could degrade everyone
          else. Both are visible on <code>GET /v1/key</code> and adjustable per
          key in the dashboard.
        </p>
        <p>
          Exceeding either returns <code>429</code> with{" "}
          <code>rate_limit_exceeded</code> or{" "}
          <code>token_rate_limit_exceeded</code>.
        </p>
      </Section>

      <Section id="mail" title="Transactional email">
        <p>
          <code className="text-zinc-300">POST /v1/emails</code> — the same key,
          credit balance and dashboard as the AI product.
        </p>
        <p>
          Two prerequisites: enable Mail on the account, and verify a sending
          domain. Sending from an unverified identity is rejected before the
          request leaves us, because a rejected attempt still counts against our
          provider reputation.
        </p>
        <Code>{`curl ${GATEWAY}/v1/emails \\
  -H "Authorization: Bearer sk_live_your_key" \\
  -H "Content-Type: application/json" \\
  -d '{
    "from": "Support <help@yourdomain.com>",
    "to": ["customer@example.com"],
    "subject": "Your receipt",
    "html": "<p>Thanks for your order.</p>"
  }'`}</Code>
        <p>
          Accepts <code>to</code>, <code>cc</code>, <code>bcc</code>,{" "}
          <code>reply_to</code>, <code>text</code>, <code>html</code> and{" "}
          <code>tags</code>. Up to 50 recipients per message.
        </p>
        <p>
          <strong className="text-zinc-200">Key scoping.</strong> Keys carry a
          product scope. A mail-only key cannot be used for inference — worth
          using for keys that ship inside client applications, since inference
          costs orders of magnitude more per call.
        </p>
      </Section>

      <Section id="errors" title="Errors">
        <p>Errors use the OpenAI envelope, so existing SDK error handling works unchanged.</p>
        <Code>{`{
  "error": {
    "message": "Insufficient credit (balance $0.0000).",
    "type": "insufficient_quota",
    "code": "insufficient_credit"
  }
}`}</Code>
        <div className="overflow-hidden rounded-xl border border-border">
          <table className="w-full text-xs">
            <thead className="bg-zinc-900/60 text-left uppercase tracking-wide text-muted">
              <tr>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Code</th>
                <th className="px-3 py-2 font-medium">Meaning</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {[
                ["401", "invalid_api_key", "Key is wrong or revoked"],
                ["402", "insufficient_credit", "Balance exhausted — top up"],
                ["402", "spend_cap_reached", "This key hit its own spend cap"],
                ["403", "model_not_allowed", "Key is restricted to other models"],
                ["404", "model_not_found", "No such model, or not enabled"],
                ["429", "rate_limit_exceeded", "Too many requests this minute"],
                ["429", "token_rate_limit_exceeded", "Too many tokens this minute"],
                ["400", "content_filter", "Blocked by content policy"],
                ["503", "upstream_unavailable", "Model temporarily unavailable"],
                ["403", "product_not_enabled", "Enable the product on your account"],
                ["403", "product_not_in_scope", "Key is not scoped for this product"],
                ["403", "no_verified_sender", "Verify a sending domain first"],
                ["403", "sender_not_verified", "From address is not a verified identity"],
              ].map(([s, c, m]) => (
                <tr key={c}>
                  <td className="px-3 py-2 font-mono">{s}</td>
                  <td className="px-3 py-2 font-mono">{c}</td>
                  <td className="px-3 py-2 text-muted">{m}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          Every response carries <code>x-request-id</code>. Quote it to support
          and we can trace the request end to end.
        </p>
      </Section>

      <footer className="border-t border-border pt-8 text-xs text-muted">
        <Link href="/" className="hover:text-zinc-100">← Back to Serve</Link>
      </footer>
    </main>
  );
}
