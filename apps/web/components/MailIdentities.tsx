"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

interface DnsRecord {
  type: string;
  name: string;
  value: string;
  ttl?: number;
  note?: string;
}

interface Identity {
  id: string;
  identity: string;
  kind: "domain" | "email";
  status: "pending" | "verified" | "failed";
  verified_at: string | null;
  last_checked_at: string | null;
  created_at: string;
  dns_records: DnsRecord[];
  recommended: DnsRecord[];
}

/**
 * Sending-domain management.
 *
 * The flow is: add a domain, publish three DKIM CNAMEs, wait. The waiting is
 * the hard part of the UX — DNS propagation can take hours — so this page
 * leans on two things: a background cron that re-checks hourly without the
 * customer doing anything, and copy that states the expected wait up front so
 * "pending" does not read as "broken".
 */
export function MailIdentities({ initial }: { initial: Identity[] }) {
  const router = useRouter();
  const [identities, setIdentities] = useState<Identity[]>(initial);
  const [domain, setDomain] = useState("");
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function refresh() {
    const res = await fetch("/api/mail/identities");
    if (res.ok) {
      const data = await res.json();
      setIdentities(data.data ?? []);
    }
  }

  // Poll while anything is pending. Stops as soon as everything resolves so an
  // idle dashboard is not making requests forever.
  useEffect(() => {
    if (!identities.some((i) => i.status === "pending")) return;
    const timer = setInterval(refresh, 30_000);
    return () => clearInterval(timer);
  }, [identities]);

  async function addDomain(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/mail/identities", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ identity: domain.trim().toLowerCase() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message ?? data.error ?? "Could not add domain");
      setDomain("");
      setNotice(data.message ?? null);
      await refresh();
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  async function verify(identity: string) {
    setChecking(identity);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/mail/identities", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ identity, action: "verify" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message ?? data.error ?? "Check failed");
      setNotice(data.message ?? null);
      await refresh();
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setChecking(null);
    }
  }

  async function remove(identity: string) {
    if (!confirm(`Remove ${identity}? Sending from this domain will stop immediately.`)) return;
    setBusy(true);
    await fetch("/api/mail/identities", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identity }),
    });
    setBusy(false);
    await refresh();
    router.refresh();
  }

  return (
    <div className="space-y-6">
      <form onSubmit={addDomain} className="card">
        <h2 className="font-medium">Add a sending domain</h2>
        <p className="pt-1 pb-4 text-sm text-muted">
          Use a subdomain such as <code className="text-zinc-300">mail.yourdomain.com</code>{" "}
          rather than the root. A deliverability problem on a subdomain does not
          damage the reputation of your main domain.
        </p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            className="input"
            placeholder="mail.yourdomain.com"
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            aria-label="Domain to verify"
          />
          <button type="submit" className="btn-primary shrink-0" disabled={busy || domain.trim().length < 3}>
            {busy ? "Adding…" : "Add domain"}
          </button>
        </div>
        {error && <p className="pt-3 text-sm text-red-400">{error}</p>}
        {notice && <p className="pt-3 text-sm text-emerald-400">{notice}</p>}
      </form>

      {identities.length === 0 ? (
        <p className="text-sm text-muted">
          No sending domains yet. Add one above to start sending.
        </p>
      ) : (
        identities.map((id) => (
          <div key={id.id} className="card">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-sm">{id.identity}</span>
                  <StatusBadge status={id.status} />
                </div>
                <div className="pt-1 text-xs text-muted">
                  {id.status === "verified" && id.verified_at
                    ? `Verified ${new Date(id.verified_at).toLocaleDateString()}`
                    : id.last_checked_at
                      ? `Last checked ${new Date(id.last_checked_at).toLocaleTimeString()}`
                      : "Not checked yet"}
                </div>
              </div>
              <div className="flex gap-2">
                {id.status !== "verified" && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => verify(id.identity)}
                    disabled={checking === id.identity}
                  >
                    {checking === id.identity ? "Checking…" : "Check now"}
                  </button>
                )}
                <button
                  type="button"
                  className="text-xs text-red-400 hover:text-red-300"
                  onClick={() => remove(id.identity)}
                  disabled={busy}
                >
                  Remove
                </button>
              </div>
            </div>

            {id.status === "pending" && id.dns_records.length > 0 && (
              <div className="mt-4 border-t border-border pt-4">
                <p className="pb-1 text-sm font-medium">Publish these DNS records</p>
                <p className="pb-3 text-xs text-muted">
                  All three must resolve before sending is enabled. Propagation
                  usually completes within an hour but can take up to 72 — we
                  re-check automatically every hour, so you can close this page.
                </p>
                <RecordTable records={id.dns_records} />

                {id.recommended.length > 0 && (
                  <details className="mt-4">
                    <summary className="cursor-pointer text-xs text-muted hover:text-zinc-300">
                      Recommended: SPF and DMARC (not required to verify, but
                      major providers filter without them)
                    </summary>
                    <div className="pt-3">
                      <RecordTable records={id.recommended} />
                    </div>
                  </details>
                )}
              </div>
            )}

            {id.status === "verified" && (
              <div className="mt-4 border-t border-border pt-4 text-xs text-muted">
                Send from any address at this domain, e.g.{" "}
                <code className="text-zinc-300">noreply@{id.identity}</code>.
              </div>
            )}
          </div>
        ))
      )}
    </div>
  );
}

function StatusBadge({ status }: { status: Identity["status"] }) {
  const map = {
    verified: "border-emerald-700 text-emerald-400",
    pending: "border-amber-800 text-amber-400",
    failed: "border-red-800 text-red-400",
  } as const;
  return <span className={`badge ${map[status]}`}>{status}</span>;
}

function RecordTable({ records }: { records: DnsRecord[] }) {
  const [copied, setCopied] = useState<string | null>(null);

  async function copy(value: string) {
    await navigator.clipboard.writeText(value);
    setCopied(value);
    setTimeout(() => setCopied(null), 1500);
  }

  return (
    <div className="space-y-2">
      {records.map((r) => (
        <div key={r.name} className="rounded-lg border border-border bg-bg p-3">
          <div className="grid gap-2 text-xs sm:grid-cols-[60px_1fr]">
            <span className="text-muted">Type</span>
            <span className="font-mono">{r.type}</span>

            <span className="text-muted">Name</span>
            <button
              type="button"
              onClick={() => copy(r.name)}
              className="break-anywhere text-left font-mono hover:text-accent"
              title="Copy"
            >
              {r.name}
            </button>

            <span className="text-muted">Value</span>
            <button
              type="button"
              onClick={() => copy(r.value)}
              className="break-anywhere text-left font-mono hover:text-accent"
              title="Copy"
            >
              {r.value}
            </button>
          </div>
          {r.note && <p className="pt-2 text-xs text-amber-300/80">{r.note}</p>}
          {copied && (copied === r.name || copied === r.value) && (
            <p className="pt-2 text-xs text-emerald-400">Copied</p>
          )}
        </div>
      ))}
    </div>
  );
}
