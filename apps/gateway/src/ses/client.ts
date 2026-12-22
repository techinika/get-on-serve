import { AwsClient } from "aws4fetch";

/**
 * Amazon SES v2 client for Cloudflare Workers.
 *
 * Signing is identical to Bedrock — same SigV4, same aws4fetch — only the
 * service name and host differ, which is why adding mail cost so little on top
 * of the existing gateway.
 *
 * Uses the SESv2 API (`/v2/email/outbound-emails`) rather than the original
 * SES API: v2 takes JSON rather than form encoding, and exposes the identity
 * and suppression endpoints we need for domain verification.
 */

export interface SesCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
}

export class SesError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly awsCode?: string,
  ) {
    super(message);
    this.name = "SesError";
  }

  /** Worth retrying; a 4xx from SES is almost always a permanent problem. */
  get isRetryable(): boolean {
    return this.statusCode === 429 || this.statusCode >= 500;
  }
}

export interface EmailAddressList {
  ToAddresses?: string[];
  CcAddresses?: string[];
  BccAddresses?: string[];
}

export interface SendEmailInput {
  from: string;
  destination: EmailAddressList;
  subject: string;
  text?: string;
  html?: string;
  replyTo?: string[];
  /** Surfaced in SES event notifications; useful for per-tenant analytics. */
  tags?: Array<{ Name: string; Value: string }>;
  configurationSetName?: string;
}

export interface SendEmailResult {
  messageId: string;
}

export interface IdentityResult {
  /** CNAME tokens the customer must publish to verify a domain. */
  dkimTokens: string[];
  verifiedForSending: boolean;
}

export class SesClient {
  private readonly aws: AwsClient;
  private readonly region: string;

  constructor(creds: SesCredentials) {
    this.aws = new AwsClient({
      accessKeyId: creds.accessKeyId,
      secretAccessKey: creds.secretAccessKey,
      service: "ses",
      retries: 0, // SendEmail is not idempotent.
      region: creds.region,
    });
    this.region = creds.region;
  }

  private url(path: string): string {
    return `https://email.${this.region}.amazonaws.com${path}`;
  }

  private async raise(res: Response): Promise<never> {
    const text = await res.text().catch(() => "");
    let message = text || res.statusText;
    let code: string | undefined;

    try {
      const parsed = JSON.parse(text) as { message?: string; Message?: string; __type?: string };
      message = parsed.message ?? parsed.Message ?? message;
      code = parsed.__type?.split("#").pop();
    } catch {
      /* non-JSON error body */
    }
    code ??= res.headers.get("x-amzn-errortype")?.split(":")[0] ?? undefined;

    throw new SesError(message, res.status, code);
  }

  /** Sends one message. Returns the SES message id for tracing. */
  async sendEmail(input: SendEmailInput, signal?: AbortSignal): Promise<SendEmailResult> {
    const body = {
      FromEmailAddress: input.from,
      Destination: input.destination,
      ReplyToAddresses: input.replyTo,
      EmailTags: input.tags,
      ConfigurationSetName: input.configurationSetName,
      Content: {
        Simple: {
          Subject: { Data: input.subject, Charset: "UTF-8" },
          Body: {
            ...(input.text ? { Text: { Data: input.text, Charset: "UTF-8" } } : {}),
            ...(input.html ? { Html: { Data: input.html, Charset: "UTF-8" } } : {}),
          },
        },
      },
    };

    const res = await this.aws.fetch(this.url("/v2/email/outbound-emails"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });

    if (!res.ok) await this.raise(res);
    const json = (await res.json()) as { MessageId?: string };
    if (!json.MessageId) throw new SesError("No message ID returned", 502);
    return { messageId: json.MessageId };
  }

  /**
   * Registers a domain or address for sending and returns its DKIM tokens.
   * Idempotent in effect: SES returns AlreadyExistsException, which the caller
   * treats as success and follows with a status read.
   */
  async createIdentity(identity: string, signal?: AbortSignal): Promise<IdentityResult> {
    const res = await this.aws.fetch(this.url("/v2/email/identities"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        EmailIdentity: identity,
        // Easy DKIM: SES generates the keys and we hand the customer three
        // CNAMEs. The alternative (BYODKIM) would make them manage key material.
        DkimSigningAttributes: { NextSigningKeyLength: "RSA_2048_BIT" },
      }),
      signal,
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      if (!/AlreadyExists/i.test(text)) {
        throw new SesError(text || res.statusText, res.status);
      }
      // Already registered — fall through to a status read.
      return this.getIdentity(identity, signal);
    }

    const json = (await res.json()) as {
      DkimAttributes?: { Tokens?: string[] };
      VerifiedForSendingStatus?: boolean;
    };

    return {
      dkimTokens: json.DkimAttributes?.Tokens ?? [],
      verifiedForSending: json.VerifiedForSendingStatus ?? false,
    };
  }

  /** Current verification state, polled while DNS propagates. */
  async getIdentity(identity: string, signal?: AbortSignal): Promise<IdentityResult> {
    const res = await this.aws.fetch(
      this.url(`/v2/email/identities/${encodeURIComponent(identity)}`),
      { signal },
    );

    if (!res.ok) await this.raise(res);
    const json = (await res.json()) as {
      DkimAttributes?: { Tokens?: string[]; Status?: string };
      VerifiedForSendingStatus?: boolean;
    };

    return {
      dkimTokens: json.DkimAttributes?.Tokens ?? [],
      verifiedForSending: json.VerifiedForSendingStatus ?? false,
    };
  }

  async deleteIdentity(identity: string, signal?: AbortSignal): Promise<void> {
    const res = await this.aws.fetch(
      this.url(`/v2/email/identities/${encodeURIComponent(identity)}`),
      { method: "DELETE", signal },
    );
    // A 404 means it is already gone, which is the desired end state.
    if (!res.ok && res.status !== 404) await this.raise(res);
  }
}

/**
 * Checks that a From address belongs to one of the account's verified
 * identities.
 *
 * This is the control that stops one tenant sending as another's domain. SES
 * would also reject it, but only after the request has been signed with OUR
 * credentials — and a rejected attempt still counts toward our account's
 * reputation metrics. Blocking locally keeps that off our record.
 */
export function isFromAllowed(from: string, identities: string[]): boolean {
  if (!/^(?:[^<>\r\n,;]*<[^<>\s@]+@[^<>\s@]+>|[^<>\s@,;]+@[^<>\s@,;]+)$/.test(from)) return false;
  const address = extractAddress(from).toLowerCase();
  if (!address.includes("@")) return false;
  const domain = address.split("@")[1]!;

  return identities.some((raw) => {
    const identity = raw.toLowerCase();
    // An email identity authorises exactly that address; a domain identity
    // authorises every address at that domain and its subdomains.
    return identity.includes("@")
      ? identity === address
      : domain === identity || domain.endsWith(`.${identity}`);
  });
}

/** Pulls the address out of `Display Name <user@example.com>`. */
export function extractAddress(value: string): string {
  const match = /<([^>]+)>/.exec(value);
  return (match ? match[1]! : value).trim();
}
