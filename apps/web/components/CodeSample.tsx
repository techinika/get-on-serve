"use client";

import { useState } from "react";

/**
 * Quickstart snippets. The whole pitch is "change the baseURL", so the samples
 * are deliberately minimal and show that one line highlighted.
 */

const SAMPLES: Record<string, { label: string; lang: string; code: string }> = {
  python: {
    label: "Python",
    lang: "python",
    code: `from openai import OpenAI

client = OpenAI(
    api_key="sk_live_your_key_here",
    base_url="https://api.serve.get-on.tech/v1",  # <- the only change
)

response = client.chat.completions.create(
    model="claude-3-5-haiku",
    messages=[{"role": "user", "content": "Explain yourself in one line."}],
)
print(response.choices[0].message.content)`,
  },
  node: {
    label: "Node.js",
    lang: "javascript",
    code: `import OpenAI from "openai";

const client = new OpenAI({
  apiKey: "sk_live_your_key_here",
  baseURL: "https://api.serve.get-on.tech/v1", // <- the only change
});

const stream = await client.chat.completions.create({
  model: "claude-3-5-haiku",
  messages: [{ role: "user", content: "Explain yourself in one line." }],
  stream: true,
});

for await (const chunk of stream) {
  process.stdout.write(chunk.choices[0]?.delta?.content ?? "");
}`,
  },
  curl: {
    label: "cURL",
    lang: "bash",
    code: `curl https://api.serve.get-on.tech/v1/chat/completions \\
  -H "Authorization: Bearer sk_live_your_key_here" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "claude-3-5-haiku",
    "messages": [{"role": "user", "content": "Explain yourself in one line."}],
    "fallbacks": ["claude-3-haiku"],
    "cache": true
  }'`,
  },
};

export function CodeSample() {
  const [active, setActive] = useState<keyof typeof SAMPLES>("python");
  const [copied, setCopied] = useState(false);

  const sample = SAMPLES[active]!;

  async function copy() {
    await navigator.clipboard.writeText(sample.code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <div className="overflow-hidden rounded-xl border border-border">
      <div className="flex items-center justify-between border-b border-border bg-zinc-900/60 px-3">
        <div className="flex">
          {Object.entries(SAMPLES).map(([key, s]) => (
            <button
              key={key}
              type="button"
              onClick={() => setActive(key as keyof typeof SAMPLES)}
              className={`px-3 py-2.5 text-xs transition-colors ${
                active === key
                  ? "border-b-2 border-accent text-zinc-100"
                  : "text-muted hover:text-zinc-300"
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>
        <button type="button" onClick={copy} className="text-xs text-muted hover:text-zinc-100">
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto bg-surface p-4 text-xs leading-relaxed">
        <code>{sample.code}</code>
      </pre>
    </div>
  );
}
