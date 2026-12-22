"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

type Setting = "ai" | "mail" | "prompt-cache";

export function SettingsSwitch({ setting, label, enabled, children, whenEnabled }: {
  setting: Setting;
  label: string;
  enabled: boolean;
  children: React.ReactNode;
  whenEnabled?: React.ReactNode;
}) {
  const router = useRouter();
  const [on, setOn] = useState(enabled);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function toggle() {
    const cache = setting === "prompt-cache";
    setBusy(true);
    setError(false);
    setOn(!on);
    try {
      const res = await fetch(cache ? "/api/settings/prompt-cache" : "/api/settings/products", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: !on, product: cache ? undefined : setting }),
      });
      if (!res.ok) throw new Error();
      router.refresh();
    } catch {
      setOn(on);
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-medium">{label}</h2>
        <button type="button" role="switch" aria-checked={on} aria-label={label}
          aria-busy={busy} disabled={busy} onClick={toggle}
          className="flex min-h-11 shrink-0 items-center gap-2 rounded-lg px-1 text-xs font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-400 disabled:cursor-wait disabled:opacity-70">
          <span className={on ? "text-indigo-300" : "text-zinc-400"}>{busy ? "Saving…" : on ? "On" : "Off"}</span>
          <span className={`flex h-6 w-11 rounded-full p-0.5 ring-1 ring-inset ring-white/15 transition-colors ${on ? "bg-indigo-500" : "bg-zinc-700"}`}>
            <span className={`size-5 rounded-full bg-white shadow-md motion-safe:transition-transform ${on ? "translate-x-5" : "translate-x-0"}`} />
          </span>
        </button>
      </div>
      <p className="max-w-2xl text-sm text-muted">{children}</p>
      {on && whenEnabled}
      {error && <p role="alert" className="pt-2 text-sm text-red-400">Could not save this setting. Try again.</p>}
    </section>
  );
}
