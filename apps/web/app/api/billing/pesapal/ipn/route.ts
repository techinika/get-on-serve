import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import {
  getTransactionStatus,
  mapStatus,
  pesapalConfig,
} from "@/lib/pesapal";

/**
 * Pesapal IPN endpoint. Registered as POST, but Pesapal has historically used
 * GET for some integrations, so both are handled.
 *
 * Security model: the callback payload is NOT trusted. It carries no signature
 * or shared secret, so anyone who discovers this URL can POST to it. We use it
 * only as a signal to re-read the authoritative status from Pesapal's API using
 * our own credentials, and credit based on that.
 *
 * Idempotency lives in the database: `credit_payment` checks `credited_at`
 * under a row lock, so repeated IPNs for the same order credit exactly once.
 */

async function handle(request: Request) {
  const url = new URL(request.url);

  // Pesapal sends these as query params on GET and as JSON on POST.
  let orderTrackingId = url.searchParams.get("OrderTrackingId");
  let merchantReference = url.searchParams.get("OrderMerchantReference");

  if (!orderTrackingId && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as Record<string, string>;
    orderTrackingId = body.OrderTrackingId ?? body.orderTrackingId ?? null;
    merchantReference = body.OrderMerchantReference ?? body.merchantReference ?? null;
  }

  if (!orderTrackingId) {
    return NextResponse.json(
      { orderNotificationType: "IPNCHANGE", status: 500, error: "Missing OrderTrackingId" },
      { status: 400 },
    );
  }

  try {
    const cfg = pesapalConfig();

    // Authoritative read. Never credit from the callback body.
    const status = await getTransactionStatus(cfg, orderTrackingId);
    const admin = createAdminClient();

    // Trust our own stored reference over the one in the request where possible.
    if (!merchantReference) {
      const { data } = await admin
        .from("payments")
        .select("merchant_reference")
        .eq("order_tracking_id", orderTrackingId)
        .single();
      merchantReference = data?.merchant_reference ?? null;
    }

    if (!merchantReference) {
      return NextResponse.json(
        { orderNotificationType: "IPNCHANGE", status: 500, error: "Unknown payment" },
        { status: 404 },
      );
    }

    const { data, error } = await admin.rpc("credit_payment", {
      p_merchant_reference: merchantReference,
      p_order_tracking_id: orderTrackingId,
      p_status: mapStatus(status.statusCode),
      p_payment_method: status.paymentMethod ?? null,
      p_confirmation_code: status.confirmationCode ?? null,
      p_raw: status.raw,
    });

    if (error) {
      console.error("credit_payment failed", { merchantReference, error });
      return NextResponse.json(
        { orderNotificationType: "IPNCHANGE", status: 500 },
        { status: 500 },
      );
    }

    console.log("pesapal ipn processed", { merchantReference, result: data });

    // Pesapal expects exactly this envelope with status 200, otherwise it keeps
    // retrying the notification.
    return NextResponse.json({
      orderNotificationType: "IPNCHANGE",
      orderTrackingId,
      orderMerchantReference: merchantReference,
      status: 200,
    });
  } catch (err) {
    console.error("pesapal ipn error", err);
    // Returning 500 asks Pesapal to retry, which is what we want for a
    // transient failure on our side.
    return NextResponse.json(
      { orderNotificationType: "IPNCHANGE", status: 500 },
      { status: 500 },
    );
  }
}

export const POST = handle;
export const GET = handle;

// Payment state must never be served from a cache.
export const dynamic = "force-dynamic";
