import { NextResponse } from "next/server";
import { createAdminClient, getAccount } from "@/lib/supabase/server";

/**
 * PUT /api/settings/prompt-cache
 *
 * Goes through the service role rather than letting the browser update the
 * column directly: `accounts` has an UPDATE policy for owners, but routing the
 * change through here keeps a single place to add validation or audit later,
 * and avoids widening the client's column grants.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PUT(request: Request) {
  const account = await getAccount();
  if (!account) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as { enabled?: unknown };
  if (typeof body.enabled !== "boolean") {
    return NextResponse.json({ error: "`enabled` must be a boolean" }, { status: 400 });
  }

  const admin = createAdminClient();
  const { error } = await admin
    .from("accounts")
    .update({ prompt_cache_enabled: body.enabled })
    .eq("id", account.id);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ enabled: body.enabled });
}
