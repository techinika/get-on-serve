import { createClient, getAccount } from "@/lib/supabase/server";
import { KeyManager } from "@/components/KeyManager";
import { getPricedModels } from "@/lib/pricing";

export const dynamic = "force-dynamic";

export default async function KeysPage({ searchParams }: { searchParams: Promise<{ workspace?: string }> }) {
  const product = (await searchParams).workspace === "mail" ? "mail" : "ai";
  const account = (await getAccount())!;
  const supabase = await createClient();
  const models = product === "ai" ? (await getPricedModels()).models : [];

  const { data: keys } = await supabase
    .from("api_keys")
    .select(
      "id, name, key_prefix, key_last4, allowed_models, spend_cap_micro_usd, spent_micro_usd, rpm_limit, scopes, status, last_used_at, created_at",
    )
    .eq("account_id", account.id)
    .contains("scopes", [product])
    .order("created_at", { ascending: false });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">API keys</h1>
        <p className="pt-1 text-sm text-muted">
          Keys are hashed before storage, so the full value is shown exactly once
          at creation and cannot be recovered afterwards.
        </p>
      </div>

      <KeyManager
        key={product}
        product={product}
        initialKeys={keys ?? []}
        models={models.map((m) => ({ slug: m.slug, displayName: m.displayName }))}
      />
    </div>
  );
}
