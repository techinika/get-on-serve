import { NextResponse } from "next/server";
import { usdToMicro } from "@serve/shared";
import { createAdminClient, getAccount } from "@/lib/supabase/server";
import { BILLING_CURRENCY, pesapalConfig, submitOrder } from "@/lib/pesapal";

/**
 * POST /api/billing/topup
 *
 * Creates a pending payment row, then hands back a Pesapal redirect URL.
 *
 * Everything is USD: the amount charged and the credit granted are the same
 * number. There is no FX conversion, so there is no window in which the rate
 * can move between checkout and confirmation — a customer who pays $10 receives
 * $10 of credit, always. A database CHECK constraint enforces that invariant
 * independently of this code.
 */

const MIN_USD = 5;
const MAX_USD = 1000;

export async function POST(request: Request) {
  const account = await getAccount();
  if (!account) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  let body: { amountUsd?: number; workspace?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const amountUsd = Number(body.amountUsd);
  if (!Number.isFinite(amountUsd) || amountUsd < MIN_USD || amountUsd > MAX_USD) {
    return NextResponse.json(
      { error: `Top-up must be between $${MIN_USD} and $${MAX_USD}` },
      { status: 400 },
    );
  }

  // Pesapal rejects more than 2 decimal places, and the DB constraint requires
  // credit to equal round(amount * 1e6) — so round once, here, and derive the
  // credit from the rounded figure.
  const chargeAmount = Number(amountUsd.toFixed(2));
  const creditMicroUsd = usdToMicro(chargeAmount);

  let cfg;
  try {
    cfg = pesapalConfig();
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Payments unavailable" },
      { status: 503 },
    );
  }

  // Random, not sequential: this reference is visible to the payment provider
  // and in redirect URLs, so it should not leak order volume.
  const merchantReference = `AIA-${Date.now().toString(36).toUpperCase()}-${crypto
    .randomUUID()
    .slice(0, 8)
    .toUpperCase()}`;

  const admin = createAdminClient();

  const { error: insertError } = await admin.from("payments").insert({
    account_id: account.id,
    provider: "pesapal",
    merchant_reference: merchantReference,
    amount: chargeAmount,
    currency: BILLING_CURRENCY,
    credit_micro_usd: creditMicroUsd,
    fx_rate: 1,
    status: "pending",
  });

  if (insertError) {
    return NextResponse.json({ error: "Could not create payment" }, { status: 500 });
  }

  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

  try {
    const order = await submitOrder(cfg, {
      merchantReference,
      amount: chargeAmount,
      description: `Serve credit $${chargeAmount.toFixed(2)}`,
      callbackUrl: `${siteUrl}/dashboard/billing/return${body.workspace === "mail" ? "?workspace=mail" : ""}`,
      email: account.user.email ?? "",
    });

    await admin
      .from("payments")
      .update({ order_tracking_id: order.orderTrackingId })
      .eq("merchant_reference", merchantReference);

    return NextResponse.json({
      redirectUrl: order.redirectUrl,
      merchantReference,
      amount: chargeAmount,
      currency: BILLING_CURRENCY,
      creditUsd: chargeAmount,
    });
  } catch (err) {
    // Mark the row failed so it doesn't sit pending forever and get picked up
    // by the reconciliation cron.
    await admin
      .from("payments")
      .update({ status: "failed", raw_status: { error: String(err) } })
      .eq("merchant_reference", merchantReference);

    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Payment initiation failed" },
      { status: 502 },
    );
  }
}
