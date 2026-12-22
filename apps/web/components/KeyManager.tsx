"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

interface ApiKey {
  id: string;
  name: string;
  key_prefix: string;
  key_last4: string;
  allowed_models: string[];
  spend_cap_micro_usd: number | null;
  spent_micro_usd: number;
  rpm_limit: number;
  scopes: string[];
  status: string;
  last_used_at: string | null;
  created_at: string;
}

interface Props {
  initialKeys: ApiKey[];
  models: Array<{ slug: string; displayName: string }>;
}

export function KeyManager({ initialKeys, models }: Props) {
  const router = useRouter();
  const [keys, setKeys] = useState(initialKeys);
  const [creating, setCreating] = useState(false);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    name: "",
    allowedModels: [] as string[],
    spendCapUsd: "",
    rpmLimit: "120",
    // Narrowest useful default. A key that can do everything is the wrong
    // starting point when one product costs ~100x more per call than the other.
    scopes: ["ai"] as string[],
  });

  async function createKey(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    setError(null);

    try {
      const res = await fetch("/api/keys", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: form.name || "Default key",
          allowedModels: form.allowedModels,
          spendCapUsd: form.spendCapUsd ? Number(form.spendCapUsd) : undefined,
          rpmLimit: Number(form.rpmLimit) || 120,
          scopes: form.scopes,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not create key");

      // Held in component state only — never persisted, never re-fetchable.
      setNewKey(data.key);
      setForm({ name: "", allowedModels: [], spendCapUsd: "", rpmLimit: "120", scopes: ["ai"] });
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setCreating(false);
    }
  }

  async function revoke(id: string) {
    if (!confirm("Revoke this key? Applications using it will stop working within 60 seconds.")) {
      return;
    }
    const res = await fetch(`/api/keys/${id}`, { method: "DELETE" });
    if (res.ok) {
      setKeys((prev) => prev.map((k) => (k.id === id ? { ...k, status: "revoked" } : k)));
      router.refresh();
    }
  }

  return (
    <div className="space-y-6">
      {newKey && (
        <div className="card border-emerald-800 bg-emerald-950/20">
          <h2 className="pb-1 font-medium text-emerald-300">Your new API key</h2>
          <p className="pb-3 text-sm text-muted">
            Copy it now. For security we store only a hash, so this is the only
            time it can be displayed.
          </p>
          <div className="flex items-center gap-2">
            <code className="break-anywhere flex-1 rounded-lg border border-border bg-bg px-3 py-2 font-mono text-xs">
              {newKey}
            </code>
            <button
              type="button"
              className="btn-secondary shrink-0"
              onClick={() => navigator.clipboard.writeText(newKey)}
            >
              Copy
            </button>
          </div>
          <button
            type="button"
            className="pt-3 text-xs text-muted underline hover:text-zinc-100"
            onClick={() => setNewKey(null)}
          >
            I've saved it — dismiss
          </button>
        </div>
      )}

      <form onSubmit={createKey} className="card space-y-4">
        <h2 className="font-medium">Create a key</h2>

        <div className="grid gap-4 sm:grid-cols-3">
          <div>
            <label htmlFor="name" className="label">Name</label>
            <input
              id="name"
              className="input"
              placeholder="Production backend"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </div>
          <div>
            <label htmlFor="cap" className="label">Spend cap (USD)</label>
            <input
              id="cap"
              type="number"
              min="0"
              step="0.01"
              className="input"
              placeholder="Unlimited"
              value={form.spendCapUsd}
              onChange={(e) => setForm({ ...form, spendCapUsd: e.target.value })}
            />
          </div>
          <div>
            <label htmlFor="rpm" className="label">Requests / minute</label>
            <input
              id="rpm"
              type="number"
              min="1"
              max="10000"
              className="input"
              value={form.rpmLimit}
              onChange={(e) => setForm({ ...form, rpmLimit: e.target.value })}
            />
          </div>
        </div>

        <div>
          <span className="label">Products</span>
          <p className="pb-2 text-xs text-muted">
            What this key may be used for. A mail-only key cannot spend credit on
            inference, which makes it far safer to embed in a client app.
          </p>
          <div className="flex flex-wrap gap-2">
            {[
              { key: "ai", label: "AI" },
              { key: "mail", label: "Mail" },
            ].map((p) => {
              const on = form.scopes.includes(p.key);
              return (
                <button
                  key={p.key}
                  type="button"
                  onClick={() =>
                    setForm({
                      ...form,
                      scopes: on
                        ? form.scopes.filter((s) => s !== p.key)
                        : [...form.scopes, p.key],
                    })
                  }
                  className={`btn ${
                    on
                      ? "bg-accent text-white"
                      : "border border-border text-zinc-200 hover:bg-zinc-800"
                  }`}
                >
                  {p.label}
                </button>
              );
            })}
          </div>
          {form.scopes.length === 0 && (
            <p className="pt-2 text-xs text-amber-400">Select at least one product.</p>
          )}
        </div>

        <div>
          <span className="label">Restrict to models (optional)</span>
          <p className="pb-2 text-xs text-muted">
            Leave empty to allow every model. Useful when handing a key to a
            contractor or embedding it in a single-purpose service.
          </p>
          <div className="flex flex-wrap gap-1.5">
            {models.map((m) => {
              const selected = form.allowedModels.includes(m.slug);
              return (
                <button
                  key={m.slug}
                  type="button"
                  onClick={() =>
                    setForm({
                      ...form,
                      allowedModels: selected
                        ? form.allowedModels.filter((s) => s !== m.slug)
                        : [...form.allowedModels, m.slug],
                    })
                  }
                  className={`badge transition-colors ${
                    selected ? "border-accent text-accent" : "hover:border-zinc-600"
                  }`}
                >
                  {m.slug}
                </button>
              );
            })}
          </div>
        </div>

        {error && <p className="text-sm text-red-400">{error}</p>}

        <button
          type="submit"
          className="btn-primary"
          disabled={creating || form.scopes.length === 0}
        >
          {creating ? "Creating…" : "Create key"}
        </button>
      </form>

      <div className="space-y-2">
        {keys.length === 0 && (
          <p className="text-sm text-muted">No keys yet.</p>
        )}
        {keys.map((k) => (
          <div
            key={k.id}
            className={`card flex flex-wrap items-center justify-between gap-4 ${
              k.status === "revoked" ? "opacity-50" : ""
            }`}
          >
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-medium">{k.name}</span>
                {k.status === "revoked" && <span className="badge text-red-400">Revoked</span>}
                {(k.scopes ?? ["ai"]).map((sc) => (
                  <span key={sc} className="badge uppercase">{sc}</span>
                ))}
                {k.allowed_models.length > 0 && (
                  <span className="badge">{k.allowed_models.length} models</span>
                )}
              </div>
              <code className="break-anywhere text-xs text-muted">
                {k.key_prefix}••••••••••••{k.key_last4}
              </code>
              <div className="pt-1 text-xs text-muted">
                {k.rpm_limit} rpm · spent ${(k.spent_micro_usd / 1_000_000).toFixed(4)}
                {k.spend_cap_micro_usd !== null &&
                  ` of $${(k.spend_cap_micro_usd / 1_000_000).toFixed(2)} cap`}
                {k.last_used_at
                  ? ` · last used ${new Date(k.last_used_at).toLocaleDateString()}`
                  : " · never used"}
              </div>
            </div>

            {k.status === "active" && (
              <button
                type="button"
                onClick={() => revoke(k.id)}
                className="text-xs text-red-400 hover:text-red-300"
              >
                Revoke
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
