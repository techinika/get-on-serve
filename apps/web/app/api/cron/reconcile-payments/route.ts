import { createAdminClient } from "@/lib/supabase/server";
import { assertCronRequest } from "@/lib/cron-auth";
import {
  getTransactionStatus,
  mapStatus,
  pesapalConfig,
} from "@/lib/pesapal";

/**
 * POST /api/cron/reconcile-payments
 *
 * Drains the `payment_reconcile` pgmq queue, filled by the
 * `reconcile-stale-payments` cron job every 5 minutes.
 *
 * Why this exists: Pesapal IPN callbacks get lost. Without reconciliation a
 * customer who paid never receives credit and has to open a support ticket —
 * the worst possible first experience. This closes the loop automatically.
 *
 * Confirming a payment requires the Pesapal OAuth flow (request a token, then
 * look up status), which is why pg_cron hands the work to this route instead of
 * attempting HTTP from plpgsql.
 *
 * Idempotent throughout: `credit_payment` checks `credited_at` under a row
 * lock, so a payment already credited by the IPN is a no-op here.
 */

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

interface QueueMessage {
  msg_id: number;
  message: { merchant_reference: string; order_tracking_id: string };
}

export async function POST(request: Request) {
  const denied = await assertCronRequest(request);
  if (denied) return denied;

  const admin = createAdminClient();

  let cfg;
  try {
    cfg = pesapalConfig();
  } catch {
    return Response.json({ error: "Pesapal not configured" }, { status: 503 });
  }

  // Visibility timeout of 60s: if this run dies mid-way the messages reappear
  // for the next cron tick rather than being lost.
  const { data: messages, error } = await admin.rpc("queue_read", {
    p_queue: "payment_reconcile",
    p_vt: 60,
    p_qty: 20,
  });

  if (error) {
    console.error("pgmq read failed", error);
    return Response.json({ error: "Queue read failed" }, { status: 500 });
  }

  const batch = (messages ?? []) as QueueMessage[];
  let credited = 0;
  let stillPending = 0;
  let failed = 0;

  for (const msg of batch) {
    const { merchant_reference, order_tracking_id } = msg.message;

    try {
      const status = await getTransactionStatus(cfg, order_tracking_id);
      const mapped = mapStatus(status.statusCode);

      const { data: result } = await admin.rpc("credit_payment", {
        p_merchant_reference: merchant_reference,
        p_order_tracking_id: order_tracking_id,
        p_status: mapped,
        p_payment_method: status.paymentMethod ?? null,
        p_confirmation_code: status.confirmationCode ?? null,
        p_raw: status.raw,
      });

      if (mapped === "completed") credited++;
      else if (mapped === "invalid") stillPending++;
      else failed++;

      console.log("reconciled payment", { merchant_reference, mapped, result });

      // Archive rather than delete: keeps an audit trail of what was reconciled
      // and when. The purge-queue-archives cron trims it after 30 days.
      await admin.rpc("queue_archive", {
        p_queue: "payment_reconcile",
        p_msg_id: msg.msg_id,
      });
    } catch (err) {
      // Leave the message on the queue; its visibility timeout expires and the
      // next cron run retries it.
      console.error("reconcile failed", { merchant_reference, error: String(err) });
      failed++;
    }
  }

  return Response.json({
    processed: batch.length,
    credited,
    still_pending: stillPending,
    failed,
  });
}
