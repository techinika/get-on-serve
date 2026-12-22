import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

type CookieToSet = { name: string; value: string; options?: CookieOptions };

/**
 * Refreshes the Supabase session on every request and gates /dashboard.
 *
 * Server Components cannot write cookies, so token refresh has to happen here.
 * Without it, sessions silently expire after an hour.
 */
export async function updateSession(request: NextRequest) {
  const { pathname, searchParams } = request.nextUrl;

  /*
   * SELF-HEALING SIGN-IN.
   *
   * Supabase only redirects to URLs on its allow list. If
   * `<site>/auth/callback` has not been added under Authentication → URL
   * Configuration, Supabase silently falls back to the project's Site URL —
   * usually the homepage — and appends `?code=...` there instead. The user
   * lands on a page with no handler, so sign-in appears to do nothing.
   *
   * Rather than depend on that console setting being right, treat an auth code
   * on ANY path as a sign-in attempt and hand it to the real callback.
   */
  const code = searchParams.get("code");
  if (code && pathname !== "/auth/callback") {
    const callback = new URL("/auth/callback", request.url);
    callback.searchParams.set("code", code);
    const next = searchParams.get("next");
    if (next) callback.searchParams.set("next", next);
    return NextResponse.redirect(callback);
  }

  // Supabase reports failures as query params too; forward them so the login
  // page can explain what happened instead of rendering a blank form.
  const authError = searchParams.get("error");
  const errorCode = searchParams.get("error_code");
  if ((authError || errorCode) && pathname !== "/login" && pathname !== "/auth/callback") {
    const login = new URL("/login", request.url);
    login.searchParams.set("error", errorCode || authError || "unknown");
    const desc = searchParams.get("error_description");
    if (desc) login.searchParams.set("error_description", desc);
    return NextResponse.redirect(login);
  }

  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (cookiesToSet: CookieToSet[]) => {
          for (const { name, value } of cookiesToSet) {
            request.cookies.set(name, value);
          }
          response = NextResponse.next({ request });
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, options);
          }
        },
      },
    },
  );

  // Must be getUser(), not getSession(): getUser revalidates the JWT against
  // Supabase, whereas getSession trusts a cookie that could be forged.
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user && pathname.startsWith("/dashboard")) {
    const loginUrl = new URL("/login", request.url);
    // Preserve intent so the user lands where they were headed after signing in.
    const mail = searchParams.get("workspace") === "mail";
    const smtp = mail && searchParams.get("tab") === "smtp";
    loginUrl.searchParams.set("next", pathname + (mail ? "?workspace=mail" : "") + (smtp ? "&tab=smtp" : ""));
    return NextResponse.redirect(loginUrl);
  }

  if (user && pathname === "/login") {
    return NextResponse.redirect(new URL("/dashboard", request.url));
  }

  return response;
}
