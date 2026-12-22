import Link from "next/link";
import { createClient, getAccount } from "@/lib/supabase/server";
import { MailIdentities } from "@/components/MailIdentities";

export const dynamic = "force-dynamic";

interface DbIdentity {
  id: string;
  identity: string;
  kind: "domain" | "email";
  status: "pending" | "verified" | "failed";
  dkim_tokens: string[];
  verified_at: string | null;
  last_checked_at: string | null;
  created_at: string;
}

/**
 * Mail product dashboard.
 *
 * Identities are read straight from Postgres for the initial render — RLS scopes
 * them to the account — rather than proxying through the gateway. The gateway
 * round trip is only needed for operations that must touch SES (create, verify,
 * delete), and paying for it on page load would add latency for nothing.
 *
 * DNS records are derived here using the same rule as the gateway, so the first
 * paint already shows them without waiting on a client fetch.
 */
export default async function MailPage() {
  const account = (await getAccount())!;
  const supabase = await createClient();

  const [{ data: rows }, { data: pricing }, { data: acct }] = await Promise.all([
    supabase
      .from("sender_identities")
      .select("id, identity, kind, status, dkim_tokens, verified_at, last_checked_at, created_at")
      .eq("account_id", account.id)
      .order("created_at", { ascending: false }),
    supabase.from("mail_pricing").select("*").limit(1).single(),
    supabase.from("accounts").select("mail_enabled").eq("id", account.id).single(),
  ]);

  const identities = ((rows ?? []) as DbIdentity[]).map((r) => ({
    id: r.id,
    identity: r.identity,
    kind: r.kind,
    status: r.status,
    verified_at: r.verified_at,
    last_checked_at: r.last_checked_at,
    created_at: r.created_at,
    dns_records:
      r.kind === "domain"
        ? r.dkim_tokens.map((token) => ({
            type: "CNAME",
            name: `${token}._domainkey.${r.identity}`,
            value: `${token}.dkim.amazonses.com`,
            ttl: 1800,
          }))
        : [],
    recommended:
      r.kind === "domain"
        ? [
            {
              type: "TXT",
              name: r.identity,
              value: "v=spf1 include:amazonses.com ~all",
              note: "Merge with an existing SPF record rather than adding a second one — multiple SPF records invalidate each other.",
            },
            {
              type: "TXT",
              name: `_dmarc.${r.identity}`,
              value: `v=DMARC1; p=none; rua=mailto:dmarc@${r.identity}`,
              note: "Start at p=none to observe, then tighten to quarantine or reject.",
            },
          ]
        : [],
  }));

  const enabled = acct?.mail_enabled ?? false;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Mail</h1>
        <p className="pt-1 text-sm text-muted">
          Transactional email from your own domain, billed from the same credit
          balance as the AI product.
        </p>
      </div>

      {!enabled && (
        <div className="card border-amber-900/50 bg-amber-950/20">
          <h2 className="pb-1 font-medium text-amber-200">Mail is not enabled</h2>
          <p className="pb-4 text-sm text-muted">
            Enable Mail to verify your sending domain and start sending.
          </p>
          <Link href="/dashboard/settings?workspace=mail" className="btn-secondary">
            Enable in settings
          </Link>
        </div>
      )}

      {pricing && (
        <div className="card flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="text-xs uppercase tracking-wide text-muted">Price</div>
            <div className="pt-1 font-mono text-xl">
              ${Number(pricing.price_per_1k).toFixed(2)}
              <span className="text-sm text-muted"> / 1,000 recipients</span>
            </div>
          </div>
          <p className="max-w-sm text-xs text-muted">
            REST and SMTP share this rate, plus ${Number(pricing.price_per_gb)} per GB of content.
          </p>
        </div>
      )}

      {enabled && <MailIdentities initial={identities} />}

      <section className="card">
        <h2 className="pb-2 font-medium">Sending</h2>
        <p className="pb-3 text-sm text-muted">
          <Link href="/dashboard/keys?workspace=mail" className="underline">Create a REST API key</Link> for the example below or <Link href="/dashboard/keys?workspace=mail&tab=smtp" className="underline">connect with SMTP</Link>.
        </p>
        <pre className="overflow-x-auto rounded-lg border border-border bg-bg p-3 text-xs">
          <code>{`curl ${process.env.NEXT_PUBLIC_GATEWAY_URL ?? ""}/v1/emails \\
  -H "Authorization: Bearer sk_live_your_key" \\
  -H "Content-Type: application/json" \\
  -d '{
    "from": "Support <help@${identities.find((i) => i.status === "verified")?.identity ?? "yourdomain.com"}>",
    "to": ["customer@example.com"],
    "subject": "Your receipt",
    "html": "<p>Thanks for your order.</p>"
  }'`}</code>
        </pre>
        <Link
          href="/docs/mail"
          className="inline-block pt-3 text-xs text-muted underline hover:text-zinc-100"
        >
          Mail API reference
        </Link>
      </section>
    </div>
  );
}
