import Link from "next/link";
import { formatUsd } from "@serve/shared";
import { createAdminClient, getAccount } from "@/lib/supabase/server";
import {
  getTransactionStatus,
  mapStatus,
  pesapalConfig,
} from "@/lib/pesapal";

/**
 * Where Pesapal sends the customer after checkout.
 *
 * The IPN webhook is the reliable path for crediting, but it can land seconds
 * after the user is already looking at this page. So we also verify and credit
 * here — `credit_payment` is idempotent, so whichever arrives first wins and the
 * other is a no-op. Relying on the IPN alone would show a confusing "pending"
 * state to a customer who has just paid.
 */

export const dynamic = "force-dynamic";

export default async function BillingReturnPage({
  searchParams,
}: {
  searchParams: Promise<{ OrderTrackingId?: string; OrderMerchantReference?: string; workspace?: string }>;
}) {
  const params = await searchParams;
  const mail = params.workspace === "mail";
  const account = await getAccount();

  const orderTrackingId = params.OrderTrackingId;
  const merchantReference = params.OrderMerchantReference;

  let state: "completed" | "pending" | "failed" | "unknown" = "unknown";
  let credited = 0;

  if (account && orderTrackingId && merchantReference) {
    try {
      const cfg = pesapalConfig();
      const status = await getTransactionStatus(cfg, orderTrackingId);
      const mapped = mapStatus(status.statusCode);

      const admin = createAdminClient();
      const { data } = await admin.rpc("credit_payment", {
        p_merchant_reference: merchantReference,
        p_order_tracking_id: orderTrackingId,
        p_status: mapped,
        p_payment_method: status.paymentMethod ?? null,
        p_confirmation_code: status.confirmationCode ?? null,
        p_raw: status.raw,
      });

      credited = Number((data as { credited?: number })?.credited ?? 0);
      state = mapped === "completed" ? "completed" : mapped === "failed" ? "failed" : "pending";
    } catch {
      state = "pending";
    }
  }

  const copy = {
    completed: {
      title: "Payment confirmed",
      body: credited
        ? `${formatUsd(credited, 2)} of credit has been added to your account.`
        : "Your credit has been applied.",
      tone: "text-emerald-400",
    },
    pending: {
      title: "Payment processing",
      body: "We are waiting for confirmation from Pesapal. Your credit will appear within a few minutes — you can safely close this page.",
      tone: "text-amber-400",
    },
    failed: {
      title: "Payment failed",
      body: "The payment did not complete. You have not been charged. Please try again.",
      tone: "text-red-400",
    },
    unknown: {
      title: "Nothing to confirm",
      body: "We could not find a payment to verify from this link.",
      tone: "text-muted",
    },
  }[state];

  return (
    <div className="mx-auto max-w-md py-12 text-center">
      <h1 className={`text-xl font-semibold ${copy.tone}`}>{copy.title}</h1>
      <p className="pt-2 text-sm text-muted">{copy.body}</p>

      {merchantReference && (
        <code className="mt-4 inline-block text-xs text-muted">{merchantReference}</code>
      )}

      <div className="flex justify-center gap-2 pt-8">
        <Link href={mail ? "/dashboard/billing?workspace=mail" : "/dashboard/billing"} className="btn-secondary">Back to billing</Link>
        <Link href={mail ? "/dashboard/mail" : "/dashboard/playground"} className="btn-primary">Start building</Link>
      </div>
    </div>
  );
}
