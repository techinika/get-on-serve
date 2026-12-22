import { NextResponse } from "next/server";
import { createAdminClient, getAccount } from "@/lib/supabase/server";

/**
 * PUT /api/settings/products — toggle a product on or off for the account.
 *
 * Flags rather than an exclusive choice, so switching between products or
 * running both needs no migration path.
 *
 * Disabling a product does NOT revoke keys scoped to it: the account-level flag
 * is checked on every request, so sending simply stops and resumes when
 * re-enabled. Revoking keys would force customers to reissue and redeploy after
 * a toggle they may have flipped by accident.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PUT(request: Request) {
  const account = await getAccount();
  if (!account) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as {
    product?: unknown;
    enabled?: unknown;
  };

  if (body.product !== "ai" && body.product !== "mail") {
    return NextResponse.json({ error: "`product` must be 'ai' or 'mail'" }, { status: 400 });
  }
  if (typeof body.enabled !== "boolean") {
    return NextResponse.json({ error: "`enabled` must be a boolean" }, { status: 400 });
  }

  const column = body.product === "ai" ? "ai_enabled" : "mail_enabled";

  const admin = createAdminClient();
  const { error } = await admin
    .from("accounts")
    .update({ [column]: body.enabled })
    .eq("id", account.id);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({
    product: body.product,
    enabled: body.enabled,
    ...(body.product === "mail" && body.enabled
      ? { note: "Verify a sending domain at /dashboard/mail before sending." }
      : {}),
  });
}
