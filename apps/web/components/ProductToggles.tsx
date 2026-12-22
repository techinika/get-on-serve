"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

interface Props {
  aiEnabled: boolean;
  mailEnabled: boolean;
  hasVerifiedDomain: boolean;
}

/**
 * Per-account product switches.
 *
 * Mail stays off by default because it cannot work without a verified domain —
 * enabling it first would just produce confusing send failures. The copy says so
 * rather than silently allowing a dead-end state.
 */
export function ProductToggles({ aiEnabled, mailEnabled, hasVerifiedDomain }: Props) {
  const router = useRouter();
  const [state, setState] = useState({ ai: aiEnabled, mail: mailEnabled });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function toggle(product: "ai" | "mail") {
    const next = !state[product];
    setBusy(product);
    setError(null);
    setState((s) => ({ ...s, [product]: next }));
    try {
      const res = await fetch("/api/settings/products", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ product, enabled: next }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Could not save");
      router.refresh();
    } catch (err) {
      setState((s) => ({ ...s, [product]: !next }));
      setError(err instanceof Error ? err.message : "Could not save");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="card">
      <h2 className="font-medium">Products</h2>
      <p className="pt-1 pb-4 text-sm text-muted">
        Both products draw on the same credit balance. Switch either on or off at
        any time — existing API keys are not revoked.
      </p>

      <div className="space-y-3">
        <Row
          title="AI"
          body="Chat completions and embeddings across every major model."
          on={state.ai}
          busy={busy === "ai"}
          onToggle={() => toggle("ai")}
        />
        <Row
          title="Mail"
          body="Transactional email from your own verified domain."
          on={state.mail}
          busy={busy === "mail"}
          onToggle={() => toggle("mail")}
          warning={
            state.mail && !hasVerifiedDomain ? (
              <>
                No verified domain yet — sending will fail until one is added.{" "}
                <Link href="/dashboard/mail" className="underline hover:text-zinc-100">
                  Verify a domain
                </Link>
              </>
            ) : null
          }
        />
      </div>

      {error && <p className="pt-3 text-sm text-red-400">{error}</p>}
    </div>
  );
}

function Row({
  title,
  body,
  on,
  busy,
  onToggle,
  warning,
}: {
  title: string;
  body: string;
  on: boolean;
  busy: boolean;
  onToggle: () => void;
  warning?: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border border-border bg-bg p-3">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="text-sm font-medium">{title}</div>
          <p className="pt-0.5 text-xs text-muted">{body}</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label={title}
          onClick={onToggle}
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
      {warning && <p className="pt-2 text-xs text-amber-300">{warning}</p>}
    </div>
  );
}
