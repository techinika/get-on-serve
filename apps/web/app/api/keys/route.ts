import { NextResponse } from "next/server";
import { createAdminClient, createClient, getAccount } from "@/lib/supabase/server";
import { generateApiKey } from "@/lib/keys";

/**
 * GET  /api/keys — list the account's keys (metadata only)
 * POST /api/keys — mint a new key
 *
 * Key creation is server-only by design. The plaintext key exists for exactly
 * one HTTP response and is never written to the database, so there is no
 * INSERT policy for clients on api_keys at all.
 */

export async function GET() {
  const supabase = await createClient();
  const account = await getAccount();
  if (!account) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const { data, error } = await supabase
    .from("api_keys")
    .select(
      "id, name, key_prefix, key_last4, allowed_models, spend_cap_micro_usd, spent_micro_usd, rpm_limit, scopes, status, last_used_at, created_at",
    )
    .eq("account_id", account.id)
    .order("created_at", { ascending: false });

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ keys: data });
}

export async function POST(request: Request) {
  const account = await getAccount();
  if (!account) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as {
    name?: string;
    allowedModels?: string[];
    spendCapUsd?: number;
    rpmLimit?: number;
    scopes?: string[];
  };

  // Product scope. Defaults to ai-only rather than everything: a key should
  // start with the narrowest useful access, and a mail key embedded in a client
  // app must not be able to spend credit on inference.
  const scopes = (body.scopes ?? ["ai"]).filter((s) => s === "ai" || s === "mail");
  if (scopes.length === 0) {
    return NextResponse.json(
      { error: "At least one product scope is required ('ai' and/or 'mail')" },
      { status: 400 },
    );
  }

  const admin = createAdminClient();

  // Cap the number of live keys so a scripted loop can't fill the table.
  const { count } = await admin
    .from("api_keys")
    .select("id", { count: "exact", head: true })
    .eq("account_id", account.id)
    .eq("status", "active");

  if ((count ?? 0) >= 25) {
    return NextResponse.json(
      { error: "Key limit reached (25 active). Revoke an existing key first." },
      { status: 409 },
    );
  }

  const { key, hash, prefix, last4 } = await generateApiKey();

  const { data, error } = await admin
    .from("api_keys")
    .insert({
      account_id: account.id,
      name: (body.name ?? "Default key").slice(0, 60),
      key_hash: hash,
      key_prefix: prefix,
      key_last4: last4,
      allowed_models: body.allowedModels ?? [],
      spend_cap_micro_usd:
        body.spendCapUsd && body.spendCapUsd > 0
          ? Math.round(body.spendCapUsd * 1_000_000)
          : null,
      rpm_limit: Math.min(Math.max(body.rpmLimit ?? 120, 1), 10_000),
      scopes,
    })
    .select("id, name, key_prefix, key_last4, scopes, created_at")
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json(
    {
      ...data,
      // Shown once. There is no way to retrieve it again.
      key,
      warning: "Store this key now — it cannot be shown again.",
    },
    { status: 201 },
  );
}
