import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

/**
 * Magic-link landing route. Exchanges the one-time code for a session cookie.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const { searchParams } = url;

  /*
   * Build redirects against the PUBLIC origin, not `url.origin`.
   *
   * Behind a proxy or CDN, `request.url` carries the internal origin (often
   * http://localhost:3000), so redirecting to `url.origin` would bounce the
   * user to a host they cannot reach. Prefer the configured site URL, then the
   * forwarded headers, and only fall back to the request origin for local dev.
   */
  const forwardedHost = request.headers.get("x-forwarded-host");
  const forwardedProto = request.headers.get("x-forwarded-proto") ?? "https";
  const origin =
    process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/+$/, "") ??
    (forwardedHost ? `${forwardedProto}://${forwardedHost}` : url.origin);

  // Open-redirect guard: only same-site relative paths.
  const next = searchParams.get("next") ?? "/dashboard";
  const safeNext = next.startsWith("/") && !next.startsWith("//") ? next : "/dashboard";

  const fail = (code: string, description?: string) => {
    const login = new URL("/login", origin);
    login.searchParams.set("error", code);
    if (description) login.searchParams.set("error_description", description);
    return NextResponse.redirect(login);
  };

  // Supabase reports verification failures (expired link, already used, bad
  // redirect) as query params rather than by omitting the code.
  const providerError = searchParams.get("error") ?? searchParams.get("error_code");
  if (providerError) {
    return fail(providerError, searchParams.get("error_description") ?? undefined);
  }

  const code = searchParams.get("code");
  if (!code) {
    // Reached without a code at all. Most often the implicit flow, where the
    // token arrives in the URL fragment and is therefore invisible to the
    // server. The login page explains it and the client picks it up.
    return fail("missing_code");
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.exchangeCodeForSession(code);

  if (error) {
    // Surface the real reason — "nothing happened" is the worst possible
    // feedback for a failed sign-in.
    console.error("auth callback exchange failed", {
      message: error.message,
      status: error.status,
    });
    return fail(error.code ?? "exchange_failed", error.message);
  }

  return NextResponse.redirect(new URL(safeNext, origin));
}
