import { createClient, getAccount } from "@/lib/supabase/server";
import { ByoKeyForm } from "@/components/ByoKeyForm";
import { PromptCacheToggle } from "@/components/PromptCacheToggle";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const account = (await getAccount())!;
  const supabase = await createClient();

  // Only the id and region are readable — RLS revokes SELECT on the secret
  // column, so there is no way to fetch it even with a correct query.
  const { data } = await supabase
    .from("accounts")
    .select("byo_aws_access_key_id, byo_aws_region, prompt_cache_enabled")
    .eq("id", account.id)
    .single();

  const keyId = data?.byo_aws_access_key_id ?? null;
  const masked = keyId ? `${keyId.slice(0, 8)}${"•".repeat(8)}${keyId.slice(-4)}` : null;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Settings</h1>
        <p className="pt-1 text-sm text-muted">Account-level behaviour and billing mode.</p>
      </div>

      <PromptCacheToggle enabled={data?.prompt_cache_enabled ?? true} />
      <ByoKeyForm currentKeyId={masked} currentRegion={data?.byo_aws_region ?? null} />
    </div>
  );
}
