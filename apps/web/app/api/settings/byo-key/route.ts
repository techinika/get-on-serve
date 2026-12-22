import { NextResponse } from "next/server";
import { createAdminClient, getAccount } from "@/lib/supabase/server";

/**
 * PUT    /api/settings/byo-key — store the account's own Bedrock credentials
 * DELETE /api/settings/byo-key — revert to platform credentials
 *
 * BYO-key mode: requests are signed with the customer's AWS credentials instead
 * of ours. Their bill, their Bedrock quota, our routing and tooling. It also
 * sidesteps the resale question entirely, which makes it the right shape for
 * enterprise customers with procurement constraints.
 *
 * The secret is write-only from the browser's perspective — RLS revokes SELECT
 * on `byo_aws_secret_key` for the `authenticated` role, so it can be set and
 * cleared but never read back.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Narrow allowlist: these are the regions with broad Bedrock coverage. A typo
// here would fail at request time with an opaque signing error.
const REGIONS = new Set([
  "us-east-1", "us-east-2", "us-west-2",
  "eu-west-1", "eu-west-2", "eu-west-3", "eu-central-1", "eu-north-1",
  "ap-south-1", "ap-southeast-1", "ap-southeast-2", "ap-northeast-1",
  "ca-central-1", "sa-east-1",
]);

export async function PUT(request: Request) {
  const account = await getAccount();
  if (!account) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as {
    accessKeyId?: string;
    secretAccessKey?: string;
    region?: string;
  };

  const accessKeyId = (body.accessKeyId ?? "").trim();
  const secretAccessKey = (body.secretAccessKey ?? "").trim();
  const region = (body.region ?? "").trim();

  // AWS access key ids are 20 chars and begin AKIA (long-lived) or ASIA
  // (temporary). Catching the shape here turns a confusing 403 from Bedrock
  // into an immediate, specific message.
  if (!/^(AKIA|ASIA)[0-9A-Z]{16}$/.test(accessKeyId)) {
    return NextResponse.json(
      { error: "Access key ID should be 20 characters beginning AKIA or ASIA." },
      { status: 400 },
    );
  }
  if (secretAccessKey.length < 40) {
    return NextResponse.json(
      { error: "Secret access key looks too short — it should be 40 characters." },
      { status: 400 },
    );
  }
  if (!REGIONS.has(region)) {
    return NextResponse.json(
      { error: `Unsupported region. Choose one of: ${[...REGIONS].join(", ")}` },
      { status: 400 },
    );
  }

  const admin = createAdminClient();
  const { error } = await admin
    .from("accounts")
    .update({
      byo_aws_access_key_id: accessKeyId,
      byo_aws_secret_key: secretAccessKey,
      byo_aws_region: region,
    })
    .eq("id", account.id);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({
    enabled: true,
    accessKeyId: `${accessKeyId.slice(0, 8)}${"•".repeat(8)}${accessKeyId.slice(-4)}`,
    region,
    note:
      "Requests now use your AWS credentials and are billed to your AWS account. " +
      "Platform guardrails no longer apply — content policy is yours to enforce.",
  });
}

export async function DELETE() {
  const account = await getAccount();
  if (!account) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const admin = createAdminClient();
  const { error } = await admin
    .from("accounts")
    .update({
      byo_aws_access_key_id: null,
      byo_aws_secret_key: null,
      byo_aws_region: null,
    })
    .eq("id", account.id);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ enabled: false });
}
