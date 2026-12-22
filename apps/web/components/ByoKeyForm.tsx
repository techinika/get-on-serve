"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

const REGIONS = [
  "us-east-1", "us-east-2", "us-west-2",
  "eu-west-1", "eu-west-2", "eu-west-3", "eu-central-1", "eu-north-1",
  "ap-south-1", "ap-southeast-1", "ap-southeast-2", "ap-northeast-1",
  "ca-central-1", "sa-east-1",
];

interface Props {
  /** Masked id when configured, null otherwise. The secret is never sent here. */
  currentKeyId: string | null;
  currentRegion: string | null;
}

/**
 * Bring-your-own Bedrock credentials.
 *
 * The secret is write-only: RLS revokes SELECT on the column for the
 * authenticated role, so this form can set or clear it but can never display
 * it back. That is deliberate — a page that can show you a secret is a page that
 * can leak one.
 */
export function ByoKeyForm({ currentKeyId, currentRegion }: Props) {
  const router = useRouter();
  const [accessKeyId, setAccessKeyId] = useState("");
  const [secretAccessKey, setSecretAccessKey] = useState("");
  const [region, setRegion] = useState(currentRegion ?? "eu-west-1");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const enabled = Boolean(currentKeyId);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/settings/byo-key", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accessKeyId, secretAccessKey, region }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not save credentials");
      setAccessKeyId("");
      setSecretAccessKey("");
      setNotice(data.note);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  async function disable() {
    if (!confirm("Revert to platform credentials? Requests will be billed to your Serve credit again.")) return;
    setBusy(true);
    await fetch("/api/settings/byo-key", { method: "DELETE" });
    setBusy(false);
    router.refresh();
  }

  return (
    <div className="card">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="font-medium">Use your own AWS account</h2>
          <p className="pt-1 text-sm text-muted">
            Sign requests with your own Bedrock credentials. Inference is billed
            by AWS directly to you; Serve handles routing, keys, caching and
            analytics.
          </p>
        </div>
        {enabled && <span className="badge border-emerald-700 text-emerald-400">Active</span>}
      </div>

      {enabled && (
        <div className="mt-4 rounded-lg border border-border bg-bg px-3 py-2.5 text-sm">
          <div className="font-mono text-xs">{currentKeyId}</div>
          <div className="pt-1 text-xs text-muted">Region {currentRegion}</div>
        </div>
      )}

      <form onSubmit={save} className="mt-4 space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="akid" className="label">Access key ID</label>
            <input
              id="akid"
              className="input font-mono text-xs"
              placeholder="AKIA..."
              autoComplete="off"
              value={accessKeyId}
              onChange={(e) => setAccessKeyId(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="region" className="label">Region</label>
            <select
              id="region"
              className="input"
              value={region}
              onChange={(e) => setRegion(e.target.value)}
            >
              {REGIONS.map((r) => (
                <option key={r} value={r}>{r}</option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label htmlFor="secret" className="label">Secret access key</label>
          <input
            id="secret"
            type="password"
            className="input font-mono text-xs"
            placeholder="40-character secret"
            autoComplete="off"
            value={secretAccessKey}
            onChange={(e) => setSecretAccessKey(e.target.value)}
          />
          <p className="pt-1.5 text-xs text-muted">
            Stored write-only — it cannot be displayed again. Grant only
            <code className="px-1">bedrock:InvokeModel</code> and
            <code className="px-1">bedrock:Converse*</code>.
          </p>
        </div>

        <div className="rounded-lg border border-amber-900/50 bg-amber-950/20 px-3 py-2 text-xs text-amber-200">
          In this mode our content guardrails do not apply — requests run on your
          AWS account, so enforcing your own content policy is up to you.
        </div>

        {error && <p className="text-sm text-red-400">{error}</p>}
        {notice && <p className="text-sm text-emerald-400">{notice}</p>}

        <div className="flex gap-2">
          <button
            type="submit"
            className="btn-primary"
            disabled={busy || !accessKeyId || !secretAccessKey}
          >
            {busy ? "Saving…" : enabled ? "Replace credentials" : "Enable"}
          </button>
          {enabled && (
            <button type="button" className="btn-secondary" onClick={disable} disabled={busy}>
              Revert to platform billing
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
