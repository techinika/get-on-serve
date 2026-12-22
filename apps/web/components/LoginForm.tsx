"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

/**
 * Magic-link sign-in.
 *
 * Passwordless avoids storing password hashes, handling resets, and the whole
 * credential-stuffing surface — worthwhile for a developer tool where the
 * valuable secret is the API key, not the login.
 */

/** Supabase error codes mapped to something a human can act on. */
const ERROR_COPY: Record<string, string> = {
  otp_expired: "That sign-in link has expired. Links are valid for one hour — request a new one below.",
  access_denied: "That sign-in link has already been used. Request a new one below.",
  missing_code:
    "The sign-in link did not carry a verification code. If this keeps happening, the redirect URL may not be allow-listed in Supabase.",
  exchange_failed: "We could not complete sign-in. Please request a new link.",
  link_expired: "That sign-in link has expired. Request a new one below.",
  validation_failed: "That sign-in link was not valid. Request a new one below.",
  // Extremely common in practice: the link is requested in one browser and
  // opened in another (desktop -> phone), so the PKCE verifier cookie is not
  // present where the link is opened. Worth naming explicitly, because the
  // generic wording sends people hunting for a fault that is not there.
  pkce_code_verifier_not_found:
    "This link must be opened in the same browser that requested it. Request a new link below and open it on this device.",
  flow_state_not_found:
    "This link must be opened in the same browser that requested it. Request a new link below and open it on this device.",
  bad_code_verifier:
    "This link must be opened in the same browser that requested it. Request a new link below and open it on this device.",
};

export function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const next = searchParams.get("next") ?? "/dashboard";

  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [message, setMessage] = useState("");

  // Errors arrive as query params from the callback. Previously these were set
  // but never rendered, so a failed link produced a normal-looking form and no
  // explanation whatsoever.
  const errorCode = searchParams.get("error");
  const errorDescription = searchParams.get("error_description");

  /*
   * IMPLICIT-FLOW FALLBACK.
   *
   * If the Supabase project is set to the implicit flow, the session arrives in
   * the URL fragment (`#access_token=...`). Fragments are never sent to the
   * server, so the callback route cannot see them and reports `missing_code`.
   * The browser client has `detectSessionInUrl` on by default, so simply
   * constructing it here consumes the fragment and establishes the session.
   */
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!window.location.hash.includes("access_token")) return;

    const supabase = createClient();
    supabase.auth.getSession().then(({ data }) => {
      if (data.session) {
        // Strip the fragment so a refresh does not replay it.
        window.history.replaceState(null, "", window.location.pathname);
        router.replace(next as never);
        router.refresh();
      }
    });
  }, [next, router]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setStatus("sending");

    const supabase = createClient();
    const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? window.location.origin;

    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: {
        emailRedirectTo: `${siteUrl}/auth/callback?next=${encodeURIComponent(next)}`,
      },
    });

    if (error) {
      setStatus("error");
      setMessage(error.message);
      return;
    }

    setStatus("sent");
    setMessage(`Check ${email} for your sign-in link.`);
  }

  if (status === "sent") {
    return (
      <div className="rounded-lg border border-border bg-zinc-900/50 p-4 text-sm">
        <p className="font-medium">Link sent</p>
        <p className="pt-1 text-muted">{message}</p>
        <p className="pt-3 text-xs text-muted">
          Nothing arrived? Check spam, then{" "}
          <button
            type="button"
            className="underline hover:text-zinc-100"
            onClick={() => setStatus("idle")}
          >
            try again
          </button>
          .
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {errorCode && (
        <div
          role="alert"
          className="rounded-lg border border-amber-900/60 bg-amber-950/30 px-3 py-2.5 text-sm text-amber-200"
        >
          {ERROR_COPY[errorCode] ??
            errorDescription ??
            "Sign-in could not be completed. Please request a new link."}
        </div>
      )}

      <div>
        <label htmlFor="email" className="label">Email</label>
        <input
          id="email"
          type="email"
          required
          autoComplete="email"
          className="input"
          placeholder="you@company.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </div>

      <button type="submit" className="btn-primary w-full" disabled={status === "sending"}>
        {status === "sending" ? "Sending…" : "Email me a sign-in link"}
      </button>

      {status === "error" && <p className="text-sm text-red-400">{message}</p>}
    </form>
  );
}
