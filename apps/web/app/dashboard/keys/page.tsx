import { createClient, getAccount } from "@/lib/supabase/server";
import { KeyManager } from "@/components/KeyManager";
import { getPricedModels } from "@/lib/pricing";
import Link from "next/link";

export const dynamic = "force-dynamic";

export default async function KeysPage({ searchParams }: { searchParams: Promise<{ workspace?: string; tab?: string }> }) {
  const params = await searchParams;
  const product = params.workspace === "mail" ? "mail" : "ai";
  const smtp = product === "mail" && params.tab === "smtp";
  const account = (await getAccount())!;
  const supabase = await createClient();
  const models = product === "ai" ? (await getPricedModels()).models : [];

  const { data: keys } = await supabase
    .from("api_keys")
    .select(
      "id, name, key_prefix, key_last4, allowed_models, spend_cap_micro_usd, spent_micro_usd, rpm_limit, scopes, status, last_used_at, created_at",
    )
    .eq("account_id", account.id)
    .eq("protocol", smtp ? "smtp" : "rest")
    .contains("scopes", [product])
    .order("created_at", { ascending: false });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{product === "mail" ? "Mail integrations" : "API keys"}</h1>
        <p className="pt-1 text-sm text-muted">
          {product === "mail" ? "REST and SMTP share verified senders, usage and credit. Each uses separate credentials." : "Keys are shown only once. Store them on your server."}
        </p>
      </div>

      {product === "mail" && <nav aria-label="Mail integrations" className="flex gap-2">
        <Link className={smtp ? "btn-secondary" : "btn-primary"} aria-current={!smtp ? "page" : undefined} href="/dashboard/keys?workspace=mail">REST API</Link>
        <Link className={smtp ? "btn-primary" : "btn-secondary"} aria-current={smtp ? "page" : undefined} href="/dashboard/keys?workspace=mail&tab=smtp">SMTP</Link>
      </nav>}
      {smtp && <section className="card space-y-3 text-sm">
        <h2 className="font-semibold">Outgoing mail server</h2>
        <code className="break-anywhere">{process.env.SMTP_HOST || "SMTP host not configured"}</code>
        <p>Port 587 · STARTTLS or port 465 · TLS. Authentication required.</p>
        <p>Use a <Link href="/dashboard/mail" className="underline">verified sender</Link> and the username and password generated below.</p>
        <Link className="inline-block text-teal-300 underline" href="/docs/mail#smtp">SMTP setup and test instructions →</Link>
      </section>}
      <KeyManager
        key={smtp ? "smtp" : product}
        smtp={smtp}
        product={product}
        initialKeys={keys ?? []}
        models={models.map((m) => ({ slug: m.slug, displayName: m.displayName }))}
      />
    </div>
  );
}
