"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";

const PRESETS = [5, 10, 25, 50, 100];

/**
 * Credit top-up.
 *
 * USD throughout, so there is nothing to convert and nothing to explain — the
 * amount charged is the credit received.
 */
export function TopUp() {
  const workspace = useSearchParams().get("workspace");
  const [amount, setAmount] = useState(10);
  const [custom, setCustom] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const effective = custom ? Number(custom) : amount;
  const valid = Number.isFinite(effective) && effective >= 5 && effective <= 1000;

  async function checkout() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/billing/topup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ amountUsd: effective, workspace }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not start checkout");

      // Hand off to Pesapal's hosted page. We never touch card or mobile-money
      // details, which keeps us entirely out of PCI scope.
      window.location.href = data.redirectUrl;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
      setLoading(false);
    }
  }

  return (
    <div className="card">
      <h2 className="pb-1 font-medium">Add credit</h2>
      <p className="pb-4 text-sm text-muted">
        Pay by card or mobile money via Pesapal. Credit is applied as soon as the
        payment confirms.
      </p>

      <div className="flex flex-wrap gap-2 pb-4">
        {PRESETS.map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => {
              setAmount(p);
              setCustom("");
            }}
            className={`btn ${
              !custom && amount === p
                ? "bg-accent text-white"
                : "border border-border text-zinc-200 hover:bg-zinc-800"
            }`}
          >
            ${p}
          </button>
        ))}
        <input
          type="number"
          min="5"
          max="1000"
          step="1"
          placeholder="Custom"
          className="input w-28"
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          aria-label="Custom amount in USD"
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-4">
        <div className="text-sm">
          <div className="text-muted">You pay</div>
          <div className="font-mono text-lg">
            ${valid ? effective.toFixed(2) : "—"}
          </div>
          <div className="pt-0.5 text-xs text-muted">
            Credits ${valid ? effective.toFixed(2) : "0.00"} — no conversion, no fees added
          </div>
        </div>

        <button type="button" className="btn-primary" onClick={checkout} disabled={loading || !valid}>
          {loading ? "Redirecting…" : "Continue to payment"}
        </button>
      </div>

      {!valid && (custom !== "" || false) && (
        <p className="pt-3 text-xs text-amber-400">Enter an amount between $5 and $1,000.</p>
      )}
      {error && <p className="pt-3 text-sm text-red-400">{error}</p>}
    </div>
  );
}
