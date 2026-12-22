import { authorize, type AuthContext } from "../auth.js";
import type { Ctx } from "../env.js";
import { errors } from "../errors.js";
import { SesClient, SesError, isFromAllowed, extractAddress } from "../ses/client.js";
import * as usage from "../usage.js";

/**
 * POST /v1/emails — transactional email via SES.
 *
 * Shares auth, credit, rate limiting, metering and the ledger with the AI
 * product. The only product-specific parts are the pricing dimensions (messages
 * and payload bytes rather than tokens) and the sender-identity check.
 *
 * The request shape deliberately mirrors Resend's, which is the API most
 * developers in this space already know. Matching a familiar shape is the same
 * reasoning that made the AI side OpenAI-compatible.
 */

/** Hard ceiling per request. SES caps recipients at 50 per message. */
const MAX_RECIPIENTS = 50;

interface EmailRequest {
  from?: string;
  to?: string | string[];
  cc?: string | string[];
  bcc?: string | string[];
  reply_to?: string | string[];
  subject?: string;
  text?: string;
  html?: string;
  tags?: Array<{ name: string; value: string }>;
}

const asArray = (v: string | string[] | undefined): string[] =>
  v === undefined ? [] : Array.isArray(v) ? v : [v];

export async function sendEmail(
  request: Request,
  ctx: Ctx,
  credentials: { rawKey?: string | null; accountId?: string | null; internalSecret?: string | null },
): Promise<{ response: Response; auth: AuthContext }> {
  const body = (await request.json().catch(() => {
    throw errors.badRequest("Request body must be valid JSON");
  })) as EmailRequest;

  if (!body.from) throw errors.badRequest("Missing required parameter: 'from'", "from");
  if (!body.subject) throw errors.badRequest("Missing required parameter: 'subject'", "subject");
  if (!body.text && !body.html) {
    throw errors.badRequest("Provide at least one of 'text' or 'html'", "text");
  }

  const to = asArray(body.to);
  const cc = asArray(body.cc);
  const bcc = asArray(body.bcc);
  const recipients = [...to, ...cc, ...bcc];

  if (recipients.length === 0) {
    throw errors.badRequest("At least one recipient is required in 'to'", "to");
  }
  if (recipients.length > MAX_RECIPIENTS) {
    throw errors.badRequest(
      `A maximum of ${MAX_RECIPIENTS} recipients per message is supported. Send separate requests for larger batches.`,
      "to",
    );
  }

  const malformed = recipients.find((r) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(extractAddress(r)));
  if (malformed) {
    throw errors.badRequest(`'${malformed}' is not a valid email address`, "to");
  }

  // Authorise against the mail product: the key must carry the scope and the
  // account must have mail enabled and a verified identity.
  const auth = await authorize(ctx.env, { ...credentials, product: "mail" });

  const identities = auth.sender_identities ?? [];
  if (identities.length === 0) {
    throw errors.noVerifiedSender();
  }
  if (!isFromAllowed(body.from, identities)) {
    throw errors.senderNotVerified(extractAddress(body.from), identities);
  }

  // Payload size drives the per-GB component of the price. Measured on the
  // encoded content, which is what SES actually transfers.
  const payloadBytes = new TextEncoder().encode(
    (body.text ?? "") + (body.html ?? "") + body.subject,
  ).length;

  const ses = new SesClient({
    // BYO-key accounts send from their own SES account, so their own
    // reputation and sending limits apply rather than ours.
    accessKeyId: auth.byo_access_key_id ?? ctx.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: auth.byo_secret_key ?? ctx.env.AWS_SECRET_ACCESS_KEY,
    region: auth.byo_region ?? ctx.env.AWS_REGION,
  });

  try {
    const result = await ses.sendEmail({
      from: body.from,
      destination: {
        ...(to.length ? { ToAddresses: to } : {}),
        ...(cc.length ? { CcAddresses: cc } : {}),
        ...(bcc.length ? { BccAddresses: bcc } : {}),
      },
      subject: body.subject,
      text: body.text,
      html: body.html,
      replyTo: asArray(body.reply_to),
      // Tagging every message with the account lets SES event data be
      // attributed per tenant, which is what makes per-customer bounce and
      // complaint tracking possible.
      tags: [
        { Name: "serve_account", Value: auth.account_id.replace(/-/g, "") },
        ...(body.tags ?? []).map((t) => ({ Name: t.name, Value: t.value })),
      ],
      configurationSetName: ctx.env.SES_CONFIGURATION_SET,
    });

    usage.record(ctx, {
      auth,
      modelSlug: "transactional",   // the mail_rates key
      product: "mail",
      endpoint: "emails.send",
      usage: { inputTokens: 0, outputTokens: 0 },
      messageCount: 1,
      payloadBytes,
      recipientCount: recipients.length,
      latencyMs: Date.now() - ctx.startedAt,
      statusCode: 200,
      streamed: false,
      cacheHit: false,
    });

    return {
      response: Response.json({
        id: result.messageId,
        object: "email",
        from: body.from,
        to,
        subject: body.subject,
        created_at: new Date().toISOString(),
      }),
      auth,
    };
  } catch (err) {
    if (!(err instanceof SesError)) throw err;

    usage.record(ctx, {
      auth,
      modelSlug: "transactional",
      product: "mail",
      endpoint: "emails.send",
      usage: { inputTokens: 0, outputTokens: 0 },
      messageCount: 0,
      payloadBytes,
      recipientCount: recipients.length,
      latencyMs: Date.now() - ctx.startedAt,
      statusCode: err.statusCode,
      errorCode: err.awsCode,
      streamed: false,
      cacheHit: false,
    });

    throw translateSesError(err);
  }
}

/** Maps SES failures onto our error vocabulary. */
export function translateSesError(err: SesError): ReturnType<typeof errors.upstream> {
  switch (err.awsCode) {
    case "MessageRejected":
      return errors.badRequest(
        `Message rejected: ${err.message}`,
        undefined,
      );
    case "MailFromDomainNotVerifiedException":
      return errors.badRequest(
        "The sending domain is no longer verified with the provider. Re-verify it in the dashboard.",
        "from",
      );
    case "SendingPausedException":
      // Our own fault, not the caller's — and a serious operational signal.
      return errors.upstream(
        "Email sending is temporarily paused on this account. We have been notified.",
        503,
      );
    case "AccountSuspendedException":
      return errors.upstream("Email sending is suspended. Contact support.", 503);
    case "TooManyRequestsException":
    case "ThrottlingException":
      return errors.upstream("Provider rate limit reached. Retry shortly.", 429);
    case "LimitExceededException":
      return errors.upstream("Daily sending quota reached. Retry tomorrow.", 429);
    default:
      return errors.upstream(err.message, err.statusCode >= 500 ? 502 : err.statusCode);
  }
}
