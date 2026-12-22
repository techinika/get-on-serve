"use client";

import { useState } from "react";
import { gatewayUrl } from "@/lib/gateway-url";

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
    base_url="${gatewayUrl}/v1",
)

response = client.chat.completions.create(
    model="claude-haiku-4-5",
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
  baseURL: "${gatewayUrl}/v1",
});

const stream = await client.chat.completions.create({
  model: "claude-haiku-4-5",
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
    code: `curl ${gatewayUrl}/v1/chat/completions \\
  -H "Authorization: Bearer sk_live_your_key_here" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "claude-haiku-4-5",
    "messages": [{"role": "user", "content": "Explain yourself in one line."}],
    "fallbacks": ["nova-micro"],
    "cache": true
  }'`,
  },
};

const email = {
  from: "Orders <orders@mail.example.com>",
  to: ["customer@example.com"],
  subject: "Order #1042 confirmed",
  text: "Thanks for your order. We'll email you when it ships.",
  html: "<p>Thanks for your order. We'll email you when it ships.</p>",
};
const payload = JSON.stringify(email, null, 2);
const endpoint = `${gatewayUrl}/v1/emails`;
const MAIL: typeof SAMPLES = {
  curl: { label: "cURL", lang: "bash", code: `curl -sS "${endpoint}" \\
  -H "Authorization: Bearer $SERVE_API_KEY" \\
  -H "Content-Type: application/json" \\
  --data-binary @- <<'JSON'
${payload}
JSON` },
  node: { label: "Node.js", lang: "javascript", code: `const email = ${payload};

const res = await fetch("${endpoint}", {
  method: "POST",
  headers: {
    Authorization: "Bearer " + process.env.SERVE_API_KEY,
    "Content-Type": "application/json",
  },
  body: JSON.stringify(email),
});
const data = await res.json();
if (!res.ok) throw new Error(data.error.message);
console.log(data.id);` },
  python: { label: "Python", lang: "python", code: `import os
import requests

email = ${payload}
response = requests.post(
    "${endpoint}",
    headers={"Authorization": "Bearer " + os.environ["SERVE_API_KEY"]},
    json=email, timeout=30,
)
response.raise_for_status()
print(response.json()["id"])` },
};

export function CodeSample({ product = "ai" }: { product?: "ai" | "mail" }) {
  const samples = product === "mail" ? MAIL : SAMPLES;
  const [active, setActive] = useState(product === "mail" ? "curl" : "python");
  const [copied, setCopied] = useState(false);

  const sample = samples[active]!;

  async function copy() {
    await navigator.clipboard.writeText(sample.code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <div className="overflow-hidden rounded-xl border border-border">
      <div className="flex items-center justify-between border-b border-border bg-zinc-900/60 px-3">
        <div className="flex">
          {Object.entries(samples).map(([key, s]) => (
            <button
              key={key}
              type="button"
              aria-pressed={active === key}
              onClick={() => { setActive(key); setCopied(false); }}
              className={`px-2 py-2.5 text-xs transition-colors sm:px-3 ${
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
