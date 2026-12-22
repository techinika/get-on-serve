import { authorize, type AuthContext } from "../auth.js";
import { Db } from "../db.js";
import type { Ctx } from "../env.js";
import { ApiError, errors } from "../errors.js";
import { SesClient, SesError } from "../ses/client.js";

/**
 * Sending-identity management.
 *
 * Lives in the gateway rather than the Next.js app because the gateway already
 * holds the AWS credentials and the SES client. Putting it in the web app would
 * mean a second copy of the AWS secrets in a second runtime, for no benefit —
 * the web app proxies to these endpoints instead.
 *
 *   POST   /v1/mail/identities          add a domain or address
 *   GET    /v1/mail/identities          list, with live verification state
 *   POST   /v1/mail/identities/verify   re-check one identity against SES
 *   DELETE /v1/mail/identities          remove
 */

interface IdentityRow {
  id: string;
  identity: string;
  kind: "domain" | "email";
  status: "pending" | "verified" | "failed";
  dkim_tokens: string[];
  verified_at: string | null;
  last_checked_at: string | null;
  created_at: string;
}

/** Per-account ceiling. Each identity is an SES API object and a DNS burden. */
const MAX_IDENTITIES = 25;

const DOMAIN_RE = /^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/i;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function sesFor(ctx: Ctx, auth: AuthContext): SesClient {
  return new SesClient({
    accessKeyId: auth.byo_access_key_id ?? ctx.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: auth.byo_secret_key ?? ctx.env.AWS_SECRET_ACCESS_KEY,
    region: auth.byo_region ?? ctx.env.AWS_REGION,
  });
}

/**
 * The DNS records the customer must publish. SES Easy DKIM issues three CNAME
 * tokens; all three must resolve before SES will mark the domain verified.
 */
function dnsRecords(identity: string, tokens: string[]) {
  return tokens.map((token) => ({
    type: "CNAME",
    name: `${token}._domainkey.${identity}`,
    value: `${token}.dkim.amazonses.com`,
    ttl: 1800,
  }));
}

function shape(row: IdentityRow) {
  return {
    id: row.id,
    identity: row.identity,
    kind: row.kind,
    status: row.status,
    verified_at: row.verified_at,
    last_checked_at: row.last_checked_at,
    created_at: row.created_at,
    dns_records: row.kind === "domain" ? dnsRecords(row.identity, row.dkim_tokens) : [],
    // Not required by SES, but without SPF and DMARC deliverability to Gmail
    // and Outlook degrades sharply, so the guidance travels with the records.
    recommended: row.kind === "domain"
      ? [
          {
            type: "TXT",
            name: identityRoot(row.identity),
            value: "v=spf1 include:amazonses.com ~all",
            note: "Merge with an existing SPF record rather than adding a second one — multiple SPF records invalidate each other.",
          },
          {
            type: "TXT",
            name: `_dmarc.${row.identity}`,
            value: "v=DMARC1; p=none; rua=mailto:dmarc@" + row.identity,
            note: "Start at p=none to observe, then tighten to quarantine or reject.",
          },
        ]
      : [],
  };
}

const identityRoot = (identity: string) => identity;

export async function mailIdentities(
  request: Request,
  ctx: Ctx,
  credentials: { rawKey?: string | null; accountId?: string | null; internalSecret?: string | null },
  action: "list" | "create" | "verify" | "delete",
): Promise<{ response: Response; auth: AuthContext }> {
  // Managing identities is a mail operation, so it goes through the same
  // product gate as sending.
  const auth = await authorize(ctx.env, { ...credentials, product: "mail" });
  const db = new Db(ctx.env);

  // ------------------------------------------------------------------ list
  if (action === "list") {
    const rows = await db.select<IdentityRow>(
      "sender_identities",
      `select=*&account_id=eq.${auth.account_id}&order=created_at.desc`,
    );
    return { response: Response.json({ data: rows.map(shape) }), auth };
  }

  const body = (await request.json().catch(() => ({}))) as { identity?: string };
  const identity = (body.identity ?? "").trim().toLowerCase();
  if (!identity) {
    throw errors.badRequest("Missing required parameter: 'identity'", "identity");
  }

  // ---------------------------------------------------------------- delete
  if (action === "delete") {
    const rows = await db.select<IdentityRow>(
      "sender_identities",
      `select=identity&account_id=eq.${auth.account_id}&identity=eq.${encodeURIComponent(identity)}`,
    );
    if (rows.length === 0) throw errors.badRequest(`'${identity}' is not registered`, "identity");

    // SES first: if that fails we keep the row, so the two stay consistent and
    // the operation can be retried. Deleting locally first would orphan the SES
    // identity and silently block anyone else from ever claiming the domain.
    try {
      await sesFor(ctx, auth).deleteIdentity(identity);
    } catch (err) {
      if (err instanceof SesError && err.statusCode !== 404) {
        throw new ApiError(502, "api_error", `Could not remove identity: ${err.message}`);
      }
    }

    await fetch(
      `${ctx.env.SUPABASE_URL.replace(/\/+$/, "")}/rest/v1/sender_identities` +
        `?account_id=eq.${auth.account_id}&identity=eq.${encodeURIComponent(identity)}`,
      {
        method: "DELETE",
        headers: {
          apikey: ctx.env.SUPABASE_SERVICE_ROLE_KEY,
          authorization: `Bearer ${ctx.env.SUPABASE_SERVICE_ROLE_KEY}`,
        },
      },
    );

    return { response: Response.json({ deleted: identity }), auth };
  }

  // ---------------------------------------------------------------- verify
  if (action === "verify") {
    const rows = await db.select<IdentityRow>(
      "sender_identities",
      `select=*&account_id=eq.${auth.account_id}&identity=eq.${encodeURIComponent(identity)}`,
    );
    const row = rows[0];
    if (!row) throw errors.badRequest(`'${identity}' is not registered`, "identity");

    let verified = false;
    let tokens = row.dkim_tokens;
    try {
      const state = await sesFor(ctx, auth).getIdentity(identity);
      verified = state.verifiedForSending;
      if (state.dkimTokens.length > 0) tokens = state.dkimTokens;
    } catch (err) {
      if (err instanceof SesError) {
        throw new ApiError(502, "api_error", `Could not check identity: ${err.message}`);
      }
      throw err;
    }

    const updated = await db.rpc<IdentityRow[]>("gw_set_identity_status", {
      p_account_id: auth.account_id,
      p_identity: identity,
      // Stays 'pending' rather than becoming 'failed': DNS propagation can take
      // hours, and marking it failed would imply the customer did something
      // wrong when they are simply waiting.
      p_status: verified ? "verified" : "pending",
      p_dkim_tokens: tokens,
    });

    return {
      response: Response.json({
        ...shape({ ...row, status: verified ? "verified" : "pending", dkim_tokens: tokens }),
        ...(updated?.[0] ? { verified_at: updated[0].verified_at } : {}),
        message: verified
          ? "Verified. You can now send from this domain."
          : "Not verified yet. DNS changes can take up to 72 hours to propagate; we also re-check automatically every hour.",
      }),
      auth,
    };
  }

  // ---------------------------------------------------------------- create
  const kind: "domain" | "email" = identity.includes("@") ? "email" : "domain";
  if (kind === "domain" && !DOMAIN_RE.test(identity)) {
    throw errors.badRequest(`'${identity}' is not a valid domain name`, "identity");
  }
  if (kind === "email" && !EMAIL_RE.test(identity)) {
    throw errors.badRequest(`'${identity}' is not a valid email address`, "identity");
  }

  const existing = await db.select<{ id: string }>(
    "sender_identities",
    `select=id&account_id=eq.${auth.account_id}`,
  );
  if (existing.length >= MAX_IDENTITIES) {
    throw new ApiError(
      409,
      "invalid_request_error",
      `Identity limit reached (${MAX_IDENTITIES}). Remove one first.`,
      "identity",
    );
  }

  let tokens: string[] = [];
  let alreadyVerified = false;
  try {
    const created = await sesFor(ctx, auth).createIdentity(identity);
    tokens = created.dkimTokens;
    alreadyVerified = created.verifiedForSending;
  } catch (err) {
    if (err instanceof SesError) {
      throw new ApiError(502, "api_error", `Provider rejected the identity: ${err.message}`);
    }
    throw err;
  }

  // The unique constraint on `identity` is what stops one tenant claiming
  // another's domain; a conflict here means someone else registered it.
  const result = await db.rpc<{ ok: boolean; reason?: string; row?: IdentityRow }>(
    "gw_create_identity",
    {
      p_account_id: auth.account_id,
      p_identity: identity,
      p_kind: kind,
      p_dkim_tokens: tokens,
      p_status: alreadyVerified ? "verified" : "pending",
    },
  );

  if (!result?.ok) {
    if (result?.reason === "claimed_by_another_account") {
      throw new ApiError(
        409,
        "invalid_request_error",
        `'${identity}' is already registered to another account. If you own this domain, contact support.`,
        "identity",
      );
    }
    throw new ApiError(500, "api_error", "Could not store the identity");
  }

  const row = result.row!;
  return {
    response: Response.json(
      {
        ...shape(row),
        message: alreadyVerified
          ? "Already verified with the provider — you can send immediately."
          : "Publish the DNS records below. Verification usually completes within an hour.",
      },
      { status: 201 },
    ),
    auth,
  };
}
