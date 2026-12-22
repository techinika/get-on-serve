/**
 * Pesapal API v3 client.
 *
 * Flow:
 *   1. POST /api/Auth/RequestToken            -> bearer token (expires in 5 min)
 *   2. POST /api/URLSetup/RegisterIPN         -> ipn_id (do this ONCE, store it)
 *   3. POST /api/Transactions/SubmitOrderRequest -> redirect_url + tracking id
 *   4. Pesapal calls our IPN URL on status change
 *   5. GET  /api/Transactions/GetTransactionStatus -> authoritative status
 *
 * Step 5 is non-negotiable. The IPN callback carries no signature, so its
 * payload cannot be trusted — anyone can POST to the webhook. We treat the IPN
 * purely as a "something changed, go look" nudge and always re-read status from
 * Pesapal directly before crediting anything.
 */

const TOKEN_SKEW_MS = 30_000;

/**
 * USD is the only currency this platform transacts in. Credits are held in USD,
 * Bedrock is billed in USD, and Pesapal is charged in USD — so a top-up of $10
 * grants exactly $10 of credit with no conversion step.
 *
 * NOTE: your Pesapal merchant account must be enabled for USD. Accounts
 * provisioned for M-Pesa only may be restricted to KES, in which case a USD
 * order is rejected at SubmitOrderRequest.
 */
export const BILLING_CURRENCY = "USD" as const;

export interface PesapalConfig {
  baseUrl: string;
  consumerKey: string;
  consumerSecret: string;
  ipnId: string;
  currency: typeof BILLING_CURRENCY;
}

export function pesapalConfig(): PesapalConfig {
  const cfg = {
    baseUrl: (process.env.PESAPAL_BASE_URL ?? "https://cybqa.pesapal.com/pesapalv3").replace(/\/+$/, ""),
    consumerKey: process.env.PESAPAL_CONSUMER_KEY ?? "",
    consumerSecret: process.env.PESAPAL_CONSUMER_SECRET ?? "",
    ipnId: process.env.PESAPAL_IPN_ID ?? "",
    currency: BILLING_CURRENCY,
  };

  if (!cfg.consumerKey || !cfg.consumerSecret) {
    throw new Error("Pesapal credentials are not configured");
  }
  return cfg;
}

// Tokens last 5 minutes. Caching in module scope saves a round trip per
// checkout; on serverless this survives only within a warm instance, which is
// exactly the window where it helps.
let tokenCache: { token: string; expiresAt: number } | null = null;

export async function getToken(cfg: PesapalConfig): Promise<string> {
  if (tokenCache && Date.now() < tokenCache.expiresAt - TOKEN_SKEW_MS) {
    return tokenCache.token;
  }

  const res = await fetch(`${cfg.baseUrl}/api/Auth/RequestToken`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      consumer_key: cfg.consumerKey,
      consumer_secret: cfg.consumerSecret,
    }),
    cache: "no-store",
  });

  const data = (await res.json().catch(() => ({}))) as {
    token?: string;
    expiryDate?: string;
    error?: unknown;
    message?: string;
  };

  if (!res.ok || !data.token) {
    throw new Error(`Pesapal auth failed: ${data.message ?? JSON.stringify(data.error ?? {})}`);
  }

  const expiresAt = data.expiryDate
    ? new Date(data.expiryDate).getTime()
    : Date.now() + 5 * 60_000;

  tokenCache = { token: data.token, expiresAt };
  return data.token;
}

/**
 * Registers the IPN URL. Run once per environment, then store the returned id
 * in PESAPAL_IPN_ID — registering on every request would create duplicates.
 */
export async function registerIpn(cfg: PesapalConfig, url: string): Promise<string> {
  const token = await getToken(cfg);
  const res = await fetch(`${cfg.baseUrl}/api/URLSetup/RegisterIPN`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ url, ipn_notification_type: "POST" }),
    cache: "no-store",
  });

  const data = (await res.json()) as { ipn_id?: string; error?: unknown };
  if (!res.ok || !data.ipn_id) {
    throw new Error(`IPN registration failed: ${JSON.stringify(data.error ?? data)}`);
  }
  return data.ipn_id;
}

export interface SubmitOrderInput {
  merchantReference: string;
  amount: number;
  description: string;
  callbackUrl: string;
  email: string;
  firstName?: string;
  lastName?: string;
  phone?: string;
}

export interface SubmitOrderResult {
  orderTrackingId: string;
  redirectUrl: string;
}

export async function submitOrder(
  cfg: PesapalConfig,
  input: SubmitOrderInput,
): Promise<SubmitOrderResult> {
  const token = await getToken(cfg);

  const res = await fetch(`${cfg.baseUrl}/api/Transactions/SubmitOrderRequest`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      id: input.merchantReference,
      currency: cfg.currency,
      // Pesapal rejects more than 2 decimal places.
      amount: Number(input.amount.toFixed(2)),
      description: input.description.slice(0, 100),
      callback_url: input.callbackUrl,
      notification_id: cfg.ipnId,
      billing_address: {
        email_address: input.email,
        phone_number: input.phone ?? "",
        first_name: input.firstName ?? "",
        last_name: input.lastName ?? "",
      },
    }),
    cache: "no-store",
  });

  const data = (await res.json()) as {
    order_tracking_id?: string;
    redirect_url?: string;
    error?: { code?: string; message?: string };
    status?: string;
  };

  if (!res.ok || !data.redirect_url || !data.order_tracking_id) {
    throw new Error(
      `Pesapal order failed: ${data.error?.message ?? data.error?.code ?? JSON.stringify(data)}`,
    );
  }

  return {
    orderTrackingId: data.order_tracking_id,
    redirectUrl: data.redirect_url,
  };
}

export interface TransactionStatus {
  /** Pesapal status_code: 0 INVALID, 1 COMPLETED, 2 FAILED, 3 REVERSED */
  statusCode: number;
  paymentStatus: string;
  paymentMethod?: string;
  confirmationCode?: string;
  amount?: number;
  description?: string;
  raw: unknown;
}

export async function getTransactionStatus(
  cfg: PesapalConfig,
  orderTrackingId: string,
): Promise<TransactionStatus> {
  const token = await getToken(cfg);

  const res = await fetch(
    `${cfg.baseUrl}/api/Transactions/GetTransactionStatus?orderTrackingId=${encodeURIComponent(orderTrackingId)}`,
    {
      headers: { accept: "application/json", authorization: `Bearer ${token}` },
      cache: "no-store",
    },
  );

  const data = (await res.json()) as Record<string, any>;
  if (!res.ok) throw new Error(`Status check failed: ${JSON.stringify(data)}`);

  return {
    statusCode: Number(data.status_code ?? 0),
    paymentStatus: String(data.payment_status_description ?? "UNKNOWN"),
    paymentMethod: data.payment_method ?? undefined,
    confirmationCode: data.confirmation_code ?? undefined,
    amount: data.amount !== undefined ? Number(data.amount) : undefined,
    description: data.description ?? undefined,
    raw: data,
  };
}

/** Maps Pesapal's numeric status onto our payments.status enum. */
export function mapStatus(statusCode: number): "completed" | "failed" | "reversed" | "invalid" {
  switch (statusCode) {
    case 1:
      return "completed";
    case 2:
      return "failed";
    case 3:
      return "reversed";
    default:
      return "invalid";
  }
}
