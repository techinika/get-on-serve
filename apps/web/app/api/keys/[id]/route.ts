import { NextResponse } from "next/server";
import { createAdminClient, getAccount } from "@/lib/supabase/server";

/**
 * PATCH  /api/keys/:id — rename, retarget or recap a key
 * DELETE /api/keys/:id — revoke
 *
 * Keys are revoked, never deleted: usage_events reference them, and an audit
 * trail that can be erased isn't an audit trail.
 */

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const account = await getAccount();
  if (!account) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as {
    name?: string;
    allowedModels?: string[];
    spendCapUsd?: number | null;
    rpmLimit?: number;
  };

  const update: Record<string, unknown> = {};
  if (body.name !== undefined) update.name = body.name.slice(0, 60);
  if (body.allowedModels !== undefined) update.allowed_models = body.allowedModels;
  if (body.rpmLimit !== undefined) {
    update.rpm_limit = Math.min(Math.max(body.rpmLimit, 1), 10_000);
  }
  if (body.spendCapUsd !== undefined) {
    update.spend_cap_micro_usd =
      body.spendCapUsd === null || body.spendCapUsd <= 0
        ? null
        : Math.round(body.spendCapUsd * 1_000_000);
  }

  if (Object.keys(update).length === 0) {
    return NextResponse.json({ error: "No changes supplied" }, { status: 400 });
  }

  const admin = createAdminClient();
  // Scoping by account_id as well as id prevents editing someone else's key by
  // guessing a uuid — the service role bypasses RLS, so this check is ours.
  const { data, error } = await admin
    .from("api_keys")
    .update(update)
    .eq("id", id)
    .eq("account_id", account.id)
    .select("id, name, allowed_models, spend_cap_micro_usd, rpm_limit, status")
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: "Key not found" }, { status: 404 });

  return NextResponse.json(data);
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const account = await getAccount();
  if (!account) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("api_keys")
    .update({ status: "revoked", revoked_at: new Date().toISOString() })
    .eq("id", id)
    .eq("account_id", account.id)
    .select("id, key_hash")
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: "Key not found" }, { status: 404 });

  /*
   * The gateway caches authenticated keys in KV for 60 seconds, so a revoked
   * key can still work until that entry expires. Closing that window properly
   * requires the worker to expose an authenticated purge endpoint that deletes
   * `auth:<hash>`; until then, revocation takes effect within one minute.
   */
  return NextResponse.json({
    id: data.id,
    status: "revoked",
    note: "Revocation propagates to the API within 60 seconds.",
  });
}
