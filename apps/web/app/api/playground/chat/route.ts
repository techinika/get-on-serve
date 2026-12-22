import { getAccount } from "@/lib/supabase/server";

/**
 * POST /api/playground/chat
 *
 * Streaming proxy from the browser playground to the gateway.
 *
 * The browser never holds an API key. This route verifies the Supabase session,
 * then calls the gateway with the internal shared secret and the account id, so
 * playground usage is metered and billed through exactly the same path as
 * customer API traffic. No inference logic is duplicated here.
 */

export const dynamic = "force-dynamic";
// Node runtime: getAccount reads cookies via @supabase/ssr.
export const runtime = "nodejs";

export async function POST(request: Request) {
  const account = await getAccount();
  if (!account) {
    return Response.json({ error: "Not authenticated" }, { status: 401 });
  }

  const gatewayUrl = process.env.NEXT_PUBLIC_GATEWAY_URL;
  const internalSecret = process.env.GATEWAY_INTERNAL_SECRET;

  if (!gatewayUrl || !internalSecret) {
    return Response.json(
      { error: "Playground is not configured (missing gateway URL or internal secret)" },
      { status: 503 },
    );
  }

  const body = (await request.json().catch(() => ({}))) as {
    model?: string;
    messages?: unknown[];
    temperature?: number;
    max_tokens?: number;
    system?: string;
  };

  if (!body.model || !Array.isArray(body.messages) || body.messages.length === 0) {
    return Response.json({ error: "model and messages are required" }, { status: 400 });
  }

  const messages = body.system
    ? [{ role: "system", content: body.system }, ...body.messages]
    : body.messages;

  const upstream = await fetch(`${gatewayUrl.replace(/\/+$/, "")}/v1/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-internal-secret": internalSecret,
      "x-account-id": account.id,
    },
    body: JSON.stringify({
      model: body.model,
      messages,
      stream: true,
      stream_options: { include_usage: true },
      ...(body.temperature !== undefined ? { temperature: body.temperature } : {}),
      ...(body.max_tokens !== undefined ? { max_tokens: body.max_tokens } : {}),
    }),
  });

  if (!upstream.ok || !upstream.body) {
    const detail = await upstream.text().catch(() => "");
    return new Response(detail || JSON.stringify({ error: "Gateway error" }), {
      status: upstream.status,
      headers: { "content-type": "application/json" },
    });
  }

  // Pass the SSE stream straight through. Re-encoding it would add latency and
  // risk breaking the frame boundaries the client parser relies on.
  return new Response(upstream.body, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
    },
  });
}
