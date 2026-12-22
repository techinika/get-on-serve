import { createAdminClient } from "@/lib/supabase/server";

/**
 * Shared guard for endpoints invoked by pg_cron via pg_net.
 *
 * These routes are publicly reachable, so the shared secret in `app_settings`
 * is what distinguishes a genuine cron invocation from anyone who discovers the
 * URL. Without it, a stranger could trigger payment reconciliation or flush the
 * notification queue at will.
 */
export async function assertCronRequest(request: Request): Promise<Response | null> {
  const presented = request.headers.get("x-cron-secret");
  if (!presented) {
    return Response.json({ error: "Missing x-cron-secret" }, { status: 401 });
  }

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("app_settings")
    .select("cron_secret")
    .eq("id", true)
    .single();

  if (error || !data?.cron_secret) {
    return Response.json({ error: "Cron not configured" }, { status: 503 });
  }

  // Length-prefixed constant-time comparison. The secret is 64 hex chars, so a
  // length mismatch is itself a safe early exit.
  if (!timingSafeEqual(presented, data.cron_secret)) {
    return Response.json({ error: "Invalid cron secret" }, { status: 403 });
  }

  return null;
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}
