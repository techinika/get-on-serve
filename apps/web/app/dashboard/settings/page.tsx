import { createClient, getAccount } from "@/lib/supabase/server";
import { ByoKeyForm } from "@/components/ByoKeyForm";
import Link from "next/link";
import { SettingsSwitch } from "@/components/SettingsSwitch";

export const dynamic = "force-dynamic";

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ workspace?: string }> }) {
  const mail = (await searchParams).workspace === "mail";
  const account = (await getAccount())!;
  const supabase = await createClient();

  // Only the id and region are readable — RLS revokes SELECT on the secret
  // column, so there is no way to fetch it even with a correct query.
  const [{ data }, { count: verifiedDomains }] = await Promise.all([
    supabase
      .from("accounts")
      .select("byo_aws_access_key_id, byo_aws_region, prompt_cache_enabled, ai_enabled, mail_enabled")
      .eq("id", account.id)
      .single(),
    !mail ? { count: null } : supabase
      .from("sender_identities")
      .select("id", { count: "exact", head: true })
      .eq("account_id", account.id)
      .eq("status", "verified"),
  ]);

  const keyId = data?.byo_aws_access_key_id ?? null;
  const masked = keyId ? `${keyId.slice(0, 8)}${"•".repeat(8)}${keyId.slice(-4)}` : null;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{mail ? "Mail" : "AI"} settings</h1>
        <p className="pt-1 text-sm text-muted">Switching workspaces does not change API access.</p>
      </div>

      {mail ? (
        <SettingsSwitch key="mail" setting="mail" label="Mail access" enabled={data?.mail_enabled ?? false}
          whenEnabled={<Link href="/dashboard/mail" className="mt-3 inline-block text-sm text-indigo-300 underline">
            {verifiedDomains ? "Manage sending domains" : "Verify a domain to start sending"}
          </Link>}>
          Turn off to pause sending for all Mail keys. Your keys and domains are kept.
        </SettingsSwitch>
      ) : (
        <SettingsSwitch key="ai" setting="ai" label="AI access" enabled={data?.ai_enabled ?? true}>
          Turn off to pause model requests from all AI keys and the playground. Your keys are kept.
        </SettingsSwitch>
      )}
      {!mail && <SettingsSwitch setting="prompt-cache" label="Prompt caching" enabled={data?.prompt_cache_enabled ?? true}>
        Reuse long system prompts on supported models. Cache reads cost less, but writes cost more than regular input. Turn this off if your prompts rarely repeat.
      </SettingsSwitch>}
      {!mail && <ByoKeyForm currentKeyId={masked} currentRegion={data?.byo_aws_region ?? null} />}
    </div>
  );
}
