import { formatUsd } from "@serve/shared";
import { createAdminClient } from "@/lib/supabase/server";
import { assertCronRequest } from "@/lib/cron-auth";

/**
 * POST /api/cron/notifications
 *
 * Drains the `notifications` pgmq queue, filled hourly by
 * `enqueue_low_balance_alerts`.
 *
 * Customers should find out they are out of credit from an email, not from
 * production traffic starting to 402. The database decides WHO to notify (it
 * owns the balances); this route only decides HOW to deliver it.
 *
 * Email delivery is left as a single `sendEmail` function to fill in — there is
 * no point hard-coding a provider before you have picked one. Until it is
 * implemented the queue still drains and logs, so nothing backs up.
 */

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

interface NotificationMessage {
  msg_id: number;
  message: {
    type: "low_balance";
    account_id: string;
    email: string;
    balance_micro_usd: number;
  };
}

export async function POST(request: Request) {
  const denied = await assertCronRequest(request);
  if (denied) return denied;

  const admin = createAdminClient();

  const { data: messages, error } = await admin.rpc("queue_read", {
    p_queue: "notifications",
    p_vt: 60,
    p_qty: 50,
  });

  if (error) {
    console.error("pgmq read failed", error);
    return Response.json({ error: "Queue read failed" }, { status: 500 });
  }

  const batch = (messages ?? []) as NotificationMessage[];
  let sent = 0;
  let skipped = 0;

  for (const msg of batch) {
    const { type, email, balance_micro_usd } = msg.message;

    try {
      if (type === "low_balance" && email) {
        await sendEmail({
          to: email,
          subject: "Your Serve credit is running low",
          body:
            `Your balance is ${formatUsd(balance_micro_usd, 4)}.\n\n` +
            `API requests will start failing with a 402 once it is exhausted.\n\n` +
            `Top up: ${process.env.NEXT_PUBLIC_SITE_URL ?? ""}/dashboard/billing`,
        });
        sent++;
      } else {
        skipped++;
      }

      await admin.rpc("queue_archive", {
        p_queue: "notifications",
        p_msg_id: msg.msg_id,
      });
    } catch (err) {
      // Left on the queue; retried after the visibility timeout.
      console.error("notification failed", { email, error: String(err) });
    }
  }

  return Response.json({ processed: batch.length, sent, skipped });
}

/**
 * Email delivery. Wire this to Resend, SES, Postmark or whatever you choose.
 *
 * Deliberately a stub rather than a guess: picking a provider is a decision for
 * you, and a half-configured one that silently drops mail is worse than an
 * obvious no-op. Logs so the pipeline is observably working end to end.
 */
async function sendEmail(msg: { to: string; subject: string; body: string }): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;

  if (!apiKey) {
    console.log("EMAIL_NOT_CONFIGURED", { to: msg.to, subject: msg.subject });
    return;
  }

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      from: process.env.EMAIL_FROM ?? "Serve <serve@contact.get-on.tech>",
      to: msg.to,
      subject: msg.subject,
      text: msg.body,
    }),
  });

  if (!res.ok) {
    throw new Error(`Email send failed (${res.status}): ${await res.text()}`);
  }
}
