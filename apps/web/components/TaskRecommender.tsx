"use client";

import { useState } from "react";

interface Recommendation {
  slug: string;
  displayName: string;
  provider: string;
  why: string[];
  contextWindow: number;
  pricing: { inputPer1M: number; outputPer1M: number };
  exampleCostUsd: number;
}

const EXAMPLES = [
  "A customer support chatbot for my SaaS",
  "Classify 2 million support tickets as cheaply as possible",
  "Extract structured data from scanned invoices",
  "A coding agent that can call tools",
];

export function TaskRecommender() {
  const [task, setTask] = useState("");
  const [results, setResults] = useState<Recommendation[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(value: string) {
    const query = value.trim();
    if (query.length < 3) return;

    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/recommend", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ task: query, limit: 3 }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not fetch recommendations");
      setResults(data.recommendations);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit(task);
        }}
        className="flex flex-col gap-2 sm:flex-row"
      >
        <input
          className="input"
          placeholder="e.g. summarise long legal PDFs accurately"
          value={task}
          onChange={(e) => setTask(e.target.value)}
          aria-label="Describe your task"
        />
        <button type="submit" className="btn-primary shrink-0" disabled={loading || task.trim().length < 3}>
          {loading ? "Thinking…" : "Recommend models"}
        </button>
      </form>

      <div className="flex flex-wrap gap-2 pt-3">
        {EXAMPLES.map((ex) => (
          <button
            key={ex}
            type="button"
            className="badge hover:border-accent hover:text-zinc-100"
            onClick={() => {
              setTask(ex);
              void submit(ex);
            }}
          >
            {ex}
          </button>
        ))}
      </div>

      {error && <p className="pt-4 text-sm text-red-400">{error}</p>}

      {results && results.length > 0 && (
        <ol className="grid gap-3 pt-6 sm:grid-cols-3">
          {results.map((r, i) => (
            <li key={r.slug} className="card">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-medium">{r.displayName}</div>
                  <code className="text-xs text-muted">{r.slug}</code>
                </div>
                {i === 0 && <span className="badge border-accent text-accent">Best fit</span>}
              </div>

              <ul className="space-y-1 pt-3 text-xs text-muted">
                {r.why.map((reason) => (
                  <li key={reason}>• {reason}</li>
                ))}
                <li>• {(r.contextWindow / 1000).toFixed(0)}K context</li>
              </ul>

              <div className="mt-3 border-t border-border pt-3 text-xs">
                <div className="font-mono">
                  ${r.pricing.inputPer1M.toFixed(3)} in / ${r.pricing.outputPer1M.toFixed(3)} out
                  <span className="text-muted"> per 1M</span>
                </div>
                <div className="pt-1 text-muted">
                  ≈ ${r.exampleCostUsd.toFixed(5)} per typical request
                </div>
              </div>
            </li>
          ))}
        </ol>
      )}

      {results && results.length === 0 && (
        <p className="pt-4 text-sm text-muted">
          No strong match. Try describing the task in more detail.
        </p>
      )}
    </div>
  );
}
