import { getAccount } from "@/lib/supabase/server";

/**
 * Proxy to the gateway's sender-identity endpoints.
 *
 * The browser never talks to the gateway directly and the web app never holds
 * AWS credentials — it verifies the Supabase session, then calls the gateway
 * with the internal shared secret. Same pattern as the playground proxy, and
 * the reason AWS secrets exist in exactly one runtime.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function callGateway(
  accountId: string,
  path: string,
  init: { method: string; body?: unknown },
): Promise<Response> {
  const gatewayUrl = process.env.NEXT_PUBLIC_GATEWAY_URL;
  const internalSecret = process.env.GATEWAY_INTERNAL_SECRET;

  if (!gatewayUrl || !internalSecret) {
    return Response.json(
      { error: "Mail is not configured (missing gateway URL or internal secret)" },
      { status: 503 },
    );
  }

  const upstream = await fetch(`${gatewayUrl.replace(/\/+$/, "")}${path}`, {
    method: init.method,
    headers: {
      "content-type": "application/json",
      "x-internal-secret": internalSecret,
      "x-account-id": accountId,
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });

  // Pass the gateway's status and body straight through — it already speaks our
  // error envelope, and re-wrapping would lose the specific reason codes the UI
  // relies on (no_verified_sender, product_not_enabled, and so on).
  const text = await upstream.text();
  return new Response(text, {
    status: upstream.status,
    headers: { "content-type": "application/json" },
  });
}

export async function GET() {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Not authenticated" }, { status: 401 });
  return callGateway(account.id, "/v1/mail/identities", { method: "GET" });
}

export async function POST(request: Request) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Not authenticated" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as {
    identity?: string;
    action?: "create" | "verify";
  };

  const path =
    body.action === "verify" ? "/v1/mail/identities/verify" : "/v1/mail/identities";

  return callGateway(account.id, path, {
    method: "POST",
    body: { identity: body.identity },
  });
}

export async function DELETE(request: Request) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Not authenticated" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as { identity?: string };
  return callGateway(account.id, "/v1/mail/identities", {
    method: "DELETE",
    body: { identity: body.identity },
  });
}
