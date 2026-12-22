"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

interface ModelOption {
  slug: string;
  displayName: string;
  provider: string;
  maxOutputTokens: number;
  inputPer1M: number;
  outputPer1M: number;
}

interface Message {
  role: "user" | "assistant";
  content: string;
}

interface Stats {
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
  ttftMs: number;
  totalMs: number;
}

export function Playground({ models }: { models: ModelOption[] }) {
  const router = useRouter();
  const [model, setModel] = useState(
    models.find((m) => m.slug === "claude-haiku-4-5")?.slug ?? models[0]?.slug ?? "",
  );
  const [system, setSystem] = useState("");
  const [temperature, setTemperature] = useState(0.7);
  const [maxTokens, setMaxTokens] = useState(1024);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const selected = models.find((m) => m.slug === model);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const text = input.trim();
    if (!text || streaming) return;

    const history: Message[] = [...messages, { role: "user", content: text }];
    setMessages([...history, { role: "assistant", content: "" }]);
    setInput("");
    setStreaming(true);
    setError(null);
    setStats(null);

    const controller = new AbortController();
    abortRef.current = controller;

    const startedAt = performance.now();
    let ttftMs = 0;

    try {
      const res = await fetch("/api/playground/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          model,
          messages: history,
          system: system.trim() || undefined,
          temperature,
          max_tokens: maxTokens,
        }),
      });

      if (!res.ok || !res.body) {
        const detail = await res.json().catch(() => ({}));
        throw new Error(detail?.error?.message ?? detail?.error ?? `Request failed (${res.status})`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      // SSE frames can split across network chunks, so buffer until we see the
      // blank-line delimiter rather than parsing each chunk independently.
      let buffer = "";
      let assistantText = "";
      let usage: { prompt_tokens: number; completion_tokens: number } | null = null;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";

        for (const frame of frames) {
          const line = frame.split("\n").find((l) => l.startsWith("data: "));
          if (!line) continue;

          const payload = line.slice(6).trim();
          if (payload === "[DONE]") continue;

          let parsed: any;
          try {
            parsed = JSON.parse(payload);
          } catch {
            continue;
          }

          if (parsed.error) throw new Error(parsed.error.message ?? "Model error");

          if (parsed.usage) usage = parsed.usage;

          const delta = parsed.choices?.[0]?.delta?.content;
          if (typeof delta === "string" && delta.length > 0) {
            if (ttftMs === 0) ttftMs = performance.now() - startedAt;
            assistantText += delta;
            setMessages([...history, { role: "assistant", content: assistantText }]);
            scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
          }
        }
      }

      if (usage && selected) {
        setStats({
          promptTokens: usage.prompt_tokens,
          completionTokens: usage.completion_tokens,
          costUsd:
            (usage.prompt_tokens * selected.inputPer1M +
              usage.completion_tokens * selected.outputPer1M) /
            1_000_000,
          ttftMs: Math.round(ttftMs),
          totalMs: Math.round(performance.now() - startedAt),
        });
      }

      // Balance in the header is now stale.
      router.refresh();
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      setError(err instanceof Error ? err.message : "Something went wrong");
      // Drop the empty assistant bubble so the transcript isn't left dangling.
      setMessages(history);
    } finally {
      setStreaming(false);
      abortRef.current = null;
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_260px]">
      <div className="flex min-h-[520px] flex-col rounded-xl border border-border bg-surface">
        <div ref={scrollRef} className="flex-1 space-y-4 overflow-y-auto p-5">
          {messages.length === 0 && (
            <p className="pt-20 text-center text-sm text-muted">
              Send a message to test {selected?.displayName ?? "this model"}.
            </p>
          )}

          {messages.map((m, i) => (
            <div key={i} className={m.role === "user" ? "text-right" : ""}>
              <div
                className={`inline-block max-w-[85%] whitespace-pre-wrap rounded-xl px-3.5 py-2.5 text-sm ${
                  m.role === "user"
                    ? "bg-accent text-white"
                    : "border border-border bg-bg text-zinc-200"
                }`}
              >
                {m.content || (streaming && i === messages.length - 1 ? "…" : "")}
              </div>
            </div>
          ))}

          {error && (
            <div className="rounded-lg border border-red-900 bg-red-950/30 px-3 py-2 text-sm text-red-300">
              {error}
            </div>
          )}
        </div>

        {stats && (
          <div className="flex flex-wrap gap-4 border-t border-border px-5 py-2.5 font-mono text-xs text-muted">
            <span>{stats.promptTokens} in / {stats.completionTokens} out</span>
            <span>TTFT {stats.ttftMs}ms</span>
            <span>total {stats.totalMs}ms</span>
            <span className="text-zinc-300">${stats.costUsd.toFixed(6)}</span>
          </div>
        )}

        <form onSubmit={send} className="flex gap-2 border-t border-border p-3">
          <input
            className="input"
            placeholder="Send a message…"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={streaming}
          />
          {streaming ? (
            <button
              type="button"
              className="btn-secondary shrink-0"
              onClick={() => abortRef.current?.abort()}
            >
              Stop
            </button>
          ) : (
            <button type="submit" className="btn-primary shrink-0" disabled={!input.trim()}>
              Send
            </button>
          )}
        </form>
      </div>

      <aside className="space-y-4">
        <div className="card space-y-4">
          <div>
            <label htmlFor="model" className="label">Model</label>
            <select
              id="model"
              className="input"
              value={model}
              onChange={(e) => setModel(e.target.value)}
            >
              {models.map((m) => (
                <option key={m.slug} value={m.slug}>
                  {m.displayName}
                </option>
              ))}
            </select>
            {selected && (
              <p className="pt-1.5 font-mono text-xs text-muted">
                ${selected.inputPer1M.toFixed(3)} in / ${selected.outputPer1M.toFixed(3)} out per 1M
              </p>
            )}
          </div>

          <div>
            <label htmlFor="system" className="label">System prompt</label>
            <textarea
              id="system"
              rows={4}
              className="input resize-y"
              placeholder="You are a helpful assistant."
              value={system}
              onChange={(e) => setSystem(e.target.value)}
            />
          </div>

          <div>
            <label htmlFor="temp" className="label">Temperature · {temperature}</label>
            <input
              id="temp"
              type="range"
              min="0"
              max="1"
              step="0.05"
              className="w-full accent-indigo-500"
              value={temperature}
              onChange={(e) => setTemperature(Number(e.target.value))}
            />
          </div>

          <div>
            <label htmlFor="maxtok" className="label">Max tokens</label>
            <input
              id="maxtok"
              type="number"
              min="1"
              max={selected?.maxOutputTokens ?? 4096}
              className="input"
              value={maxTokens}
              onChange={(e) => setMaxTokens(Number(e.target.value))}
            />
          </div>
        </div>

        <button
          type="button"
          className="btn-secondary w-full"
          onClick={() => {
            setMessages([]);
            setStats(null);
            setError(null);
          }}
          disabled={streaming || messages.length === 0}
        >
          Clear conversation
        </button>
      </aside>
    </div>
  );
}
