"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * Bedrock prompt caching toggle.
 *
 * On by default because it is a clear win for the common case — a long system
 * prompt reused across many requests bills the repeated portion at roughly a
 * tenth of the input rate.
 *
 * It is a toggle rather than always-on because a cache WRITE costs more than a
 * normal input token. A workload with long but never-repeated system prompts
 * would pay the write premium and never read the cache back. The gateway also
 * refuses to cache prefixes below ~4000 characters for the same reason.
 */
export function PromptCacheToggle({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const [on, setOn] = useState(enabled);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggle() {
    const next = !on;
    setBusy(true);
    setError(null);
    // Optimistic: the control should feel instant, and it reverts on failure.
    setOn(next);
    try {
      const res = await fetch("/api/settings/prompt-cache", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: next }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Could not save");
      router.refresh();
    } catch (err) {
      setOn(!next);
      setError(err instanceof Error ? err.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card flex flex-wrap items-start justify-between gap-4">
      <div className="max-w-xl">
        <h2 className="font-medium">Prompt caching</h2>
        <p className="pt-1 text-sm text-muted">
          Reuses long system prompts across requests, billing the repeated part at
          about a tenth of the input rate. Best for RAG and agent workloads that
          send the same instructions every call.
        </p>
        <p className="pt-2 text-xs text-muted">
          Turn off if your system prompts are long but never repeat — writing to
          the cache costs more than a plain input token, so it would not pay back.
        </p>
        {error && <p className="pt-2 text-sm text-red-400">{error}</p>}
      </div>

      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label="Prompt caching"
        onClick={toggle}
        disabled={busy}
        className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
          on ? "bg-accent" : "bg-zinc-700"
        } disabled:opacity-50`}
      >
        <span
          className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-transform ${
            on ? "translate-x-[22px]" : "translate-x-0.5"
          }`}
        />
      </button>
    </div>
  );
}
