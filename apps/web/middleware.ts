import type { NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";

export async function middleware(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  matcher: [
    /*
     * Everything except static assets and images. The IPN webhook is excluded
     * too — Pesapal calls it server-to-server with no session cookie, and
     * running session refresh on it would be pure overhead.
     */
    "/((?!_next/static|_next/image|favicon.ico|api/billing/pesapal|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
