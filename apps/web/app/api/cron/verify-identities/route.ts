import { createAdminClient } from "@/lib/supabase/server";
import { assertCronRequest } from "@/lib/cron-auth";

/**
 * POST /api/cron/verify-identities
 *
 * Drains the `identity_verify` queue, filled hourly by
 * `enqueue_pending_identities`.
 *
 * Why this matters: DNS propagation routinely takes hours. Without automatic
 * re-checking a customer publishes their CNAMEs, sees "pending", and has to
 * keep coming back to press Verify — and many will conclude it is broken and
 * leave. This turns verification into something that just completes.
 *
 * The SES call goes through the gateway because that is where the AWS
 * credentials live.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface QueueMessage {
  msg_id: number;
  message: { identity: string; account_id: string };
}

export async function POST(request: Request) {
  const denied = await assertCronRequest(request);
  if (denied) return denied;

  const gatewayUrl = process.env.NEXT_PUBLIC_GATEWAY_URL;
  const internalSecret = process.env.GATEWAY_INTERNAL_SECRET;
  if (!gatewayUrl || !internalSecret) {
    return Response.json({ error: "Gateway not configured" }, { status: 503 });
  }

  const admin = createAdminClient();

  const { data: messages, error } = await admin.rpc("queue_read", {
    p_queue: "identity_verify",
    p_vt: 120,
    p_qty: 25,
  });

  if (error) {
    console.error("pgmq read failed", error);
    return Response.json({ error: "Queue read failed" }, { status: 500 });
  }

  const batch = (messages ?? []) as QueueMessage[];
  let verified = 0;
  let stillPending = 0;
  let failed = 0;

  for (const msg of batch) {
    const { identity, account_id } = msg.message;

    try {
      const res = await fetch(
        `${gatewayUrl.replace(/\/+$/, "")}/v1/mail/identities/verify`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-internal-secret": internalSecret,
            "x-account-id": account_id,
          },
          body: JSON.stringify({ identity }),
        },
      );

      const data = (await res.json().catch(() => ({}))) as { status?: string };

      if (res.ok && data.status === "verified") {
        verified++;
        // Tell the customer, since they are waiting on exactly this. A failed
        // notification must not stop the verification being recorded, so the
        // error is logged rather than thrown.
        const { error: notifyError } = await admin.rpc("queue_send_notification", {
          p_type: "identity_verified",
          p_account_id: account_id,
          p_payload: { identity },
        });
        if (notifyError) {
          console.error("could not queue verification notice", {
            identity,
            error: notifyError.message,
          });
        }
      } else if (res.ok) {
        stillPending++;
      } else {
        failed++;
      }

      await admin.rpc("queue_archive", {
        p_queue: "identity_verify",
        p_msg_id: msg.msg_id,
      });
    } catch (err) {
      // Left on the queue; the visibility timeout expires and the next run
      // retries it.
      console.error("identity verify failed", { identity, error: String(err) });
      failed++;
    }
  }

  return Response.json({
    processed: batch.length,
    verified,
    still_pending: stillPending,
    failed,
  });
}
