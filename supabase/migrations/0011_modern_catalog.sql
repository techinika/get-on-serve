-- =============================================================================
-- 0011_modern_catalog.sql
--
-- Replaces the catalog with the current model generation and retires the
-- previous one.
--
-- WHY THIS IS NOW POSSIBLE: the platform region moves to us-east-1, which has
-- the cross-region inference profiles. Every current model — Claude 4.x, Nova,
-- Llama 4, DeepSeek-R1 — is profile-ONLY and therefore carries a `us.` prefix;
-- there is no prefix-free id for any of them. 0009 excluded them precisely
-- because a `us.` profile cannot resolve in an EU region.
--
-- DEPRECATION, NOT DELETION. Old models are marked `deprecated` and hidden from
-- listings, but stay enabled and resolvable:
--   * usage_events rows reference model_slug, so deleting breaks historical
--     reporting and the margin report.
--   * Customers hardcode slugs. Silently 404-ing a model someone is paying to
--     use is a worse failure than serving an older model for a while.
-- They are excluded from /v1/models and can never be chosen by auto-routing, so
-- no NEW integration picks one up.
--
-- MODEL IDENTIFIERS are the canonical Bedrock ids, which encode vendor, family,
-- release date and version: us.anthropic.claude-sonnet-4-5-20250929-v1:0 is
--   us.          cross-region inference profile, US geography
--   anthropic.   vendor
--   claude-sonnet-4-5   family and generation
--   20250929     model release date
--   v1:0         Bedrock revision of that release
-- Pinning the dated id matters: it is the only way to guarantee a customer's
-- output does not change underneath them when a vendor ships a new snapshot.
--
-- PRICING: raw AWS on-demand USD per 1M tokens, us-east-1, and APPROXIMATE.
-- Verify every row against https://aws.amazon.com/bedrock/pricing/ before
-- taking money — the margin report will flag anything underwater, but only
-- after you have already sold at a loss.
--
-- AVAILABILITY depends on granted model access as well as region. Run
-- `pnpm check:models` after applying this.
-- =============================================================================

alter table public.models
  add column if not exists deprecated boolean not null default false;

comment on column public.models.deprecated is
  'Superseded model. Still resolvable so existing integrations keep working, '
  'but hidden from /v1/models and never chosen by auto-routing.';

-- ---------------------------------------------------------------------------
-- Retire the previous generation.
-- ---------------------------------------------------------------------------
update public.models
   set deprecated = true
 where slug in (
   -- Anthropic: Claude 3 and 3.5 are superseded by the 4.x family.
   'claude-3-haiku', 'claude-3-opus', 'claude-3-5-sonnet', 'claude-3-5-haiku',
   -- Meta: Llama 3 predates Llama 4 and has only an 8K context window.
   'llama-3-70b', 'llama-3-8b', 'llama-3-3-70b',
   -- Mistral: superseded by Pixtral Large.
   'mistral-small', 'mixtral-8x7b',
   -- Cohere: Command R family is older than the current catalog.
   'command-r', 'command-r-plus',
   -- Amazon: Titan text is superseded by Nova.
   'titan-text-express'
 );

-- ---------------------------------------------------------------------------
-- Current generation. All text models here are inference profiles.
-- ---------------------------------------------------------------------------
insert into public.models (
  slug, bedrock_id, display_name, provider, api, modality, capabilities,
  context_window, max_output_tokens, input_per_1m, output_per_1m,
  cache_read_per_1m, cache_write_per_1m, intelligence, speed, tasks,
  description, enabled, requires_inference_profile, supports_prompt_cache,
  deprecated
) values

  -- ======================================================== Anthropic Claude 4
  ('claude-opus-4-1', 'us.anthropic.claude-opus-4-1-20250805-v1:0',
   'Claude Opus 4.1', 'anthropic', 'converse', 'text',
   '{streaming,tools,vision,reasoning,system_prompt,json_mode}',
   200000, 32000, 15.0, 75.0, 1.5, 18.75, 5, 2,
   '{reasoning,coding,agents,creative}',
   'Highest capability in the catalog. Reserve for genuinely hard reasoning — it costs 15x Sonnet.',
   true, true, true, false),

  ('claude-sonnet-4-5', 'us.anthropic.claude-sonnet-4-5-20250929-v1:0',
   'Claude Sonnet 4.5', 'anthropic', 'converse', 'text',
   '{streaming,tools,vision,reasoning,system_prompt,json_mode}',
   200000, 64000, 3.0, 15.0, 0.3, 3.75, 5, 4,
   '{chat,coding,agents,reasoning,rag,vision,extraction}',
   'Best all-round model for coding and agentic work. The default choice for most production traffic.',
   true, true, true, false),

  ('claude-sonnet-4', 'us.anthropic.claude-sonnet-4-20250514-v1:0',
   'Claude Sonnet 4', 'anthropic', 'converse', 'text',
   '{streaming,tools,vision,reasoning,system_prompt,json_mode}',
   200000, 64000, 3.0, 15.0, 0.3, 3.75, 4, 4,
   '{chat,coding,agents,reasoning,rag,vision}',
   'Previous Sonnet generation. Pin this if you need output stability across a 4.5 upgrade.',
   true, true, true, false),

  ('claude-haiku-4-5', 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
   'Claude Haiku 4.5', 'anthropic', 'converse', 'text',
   '{streaming,tools,vision,reasoning,system_prompt,json_mode}',
   200000, 64000, 1.0, 5.0, 0.1, 1.25, 4, 5,
   '{chat,coding,agents,summarization,extraction,rag,vision,bulk}',
   'Near-frontier quality at a third of Sonnet pricing. Best value for high-volume work.',
   true, true, true, false),

  ('claude-3-7-sonnet', 'us.anthropic.claude-3-7-sonnet-20250219-v1:0',
   'Claude 3.7 Sonnet', 'anthropic', 'converse', 'text',
   '{streaming,tools,vision,reasoning,system_prompt,json_mode}',
   200000, 64000, 3.0, 15.0, 0.3, 3.75, 4, 4,
   '{chat,coding,reasoning,rag,vision}',
   'First Claude with extended thinking. Superseded by Sonnet 4.5 but still widely pinned.',
   true, true, true, false),

  -- ============================================================= Amazon Nova
  ('nova-premier', 'us.amazon.nova-premier-v1:0',
   'Amazon Nova Premier', 'amazon', 'converse', 'text',
   '{streaming,tools,vision,system_prompt,json_mode}',
   1000000, 32000, 2.5, 12.5, null, null, 4, 3,
   '{reasoning,rag,agents,vision,summarization}',
   'One million token context. The pick for whole-repository or long-document work.',
   true, true, false, false),

  ('nova-pro', 'us.amazon.nova-pro-v1:0',
   'Amazon Nova Pro', 'amazon', 'converse', 'text',
   '{streaming,tools,vision,system_prompt,json_mode}',
   300000, 5120, 0.8, 3.2, null, null, 4, 4,
   '{chat,rag,summarization,vision,extraction,agents}',
   'Balanced multimodal workhorse with a 300K context window.',
   true, true, false, false),

  ('nova-lite', 'us.amazon.nova-lite-v1:0',
   'Amazon Nova Lite', 'amazon', 'converse', 'text',
   '{streaming,tools,vision,system_prompt,json_mode}',
   300000, 5120, 0.06, 0.24, null, null, 3, 5,
   '{chat,summarization,classification,extraction,vision,bulk}',
   'Very cheap multimodal model. Excellent for bulk classification and tagging.',
   true, true, false, false),

  ('nova-micro', 'us.amazon.nova-micro-v1:0',
   'Amazon Nova Micro', 'amazon', 'converse', 'text',
   '{streaming,tools,system_prompt,json_mode}',
   128000, 5120, 0.035, 0.14, null, null, 2, 5,
   '{classification,extraction,translation,bulk}',
   'Cheapest text model available. Built for very high volume, simple tasks.',
   true, true, false, false),

  -- ============================================================= Meta Llama 4
  ('llama-4-maverick', 'us.meta.llama4-maverick-17b-instruct-v1:0',
   'Llama 4 Maverick 17B', 'meta', 'converse', 'text',
   '{streaming,tools,vision,system_prompt}',
   1000000, 8192, 0.24, 0.97, null, null, 4, 4,
   '{chat,coding,rag,vision,summarization,agents}',
   'Mixture-of-experts with a 1M context. Strong open-weight option at a fraction of frontier pricing.',
   true, true, false, false),

  ('llama-4-scout', 'us.meta.llama4-scout-17b-instruct-v1:0',
   'Llama 4 Scout 17B', 'meta', 'converse', 'text',
   '{streaming,tools,vision,system_prompt}',
   3500000, 8192, 0.17, 0.66, null, null, 3, 5,
   '{chat,rag,summarization,classification,vision,bulk}',
   'Largest context window in the catalog. Cheap long-document processing.',
   true, true, false, false),

  -- ================================================================= DeepSeek
  ('deepseek-r1', 'us.deepseek.r1-v1:0',
   'DeepSeek-R1', 'deepseek', 'converse', 'text',
   '{streaming,reasoning,system_prompt}',
   128000, 32768, 1.35, 5.4, null, null, 4, 2,
   '{reasoning,coding,agents}',
   'Open reasoning model. Competitive on maths and code at well under frontier pricing. No tool calling.',
   true, true, false, false),

  -- ================================================================== Mistral
  ('pixtral-large', 'us.mistral.pixtral-large-2502-v1:0',
   'Pixtral Large', 'mistral', 'converse', 'text',
   '{streaming,tools,vision,system_prompt,json_mode}',
   128000, 8192, 2.0, 6.0, null, null, 4, 3,
   '{chat,coding,vision,translation,agents,reasoning}',
   'Mistral flagship multimodal model. Strongest multilingual coverage here.',
   true, true, false, false),

  -- =================================================== OpenAI open-weight
  ('gpt-oss-120b', 'openai.gpt-oss-120b-1:0',
   'GPT-OSS 120B', 'openai', 'converse', 'text',
   '{streaming,tools,reasoning,system_prompt}',
   128000, 32768, 0.15, 0.60, null, null, 4, 4,
   '{chat,coding,reasoning,agents,bulk}',
   'OpenAI open-weight model. Reasoning-capable at roughly a twentieth of Sonnet pricing.',
   true, false, false, false),

  ('gpt-oss-20b', 'openai.gpt-oss-20b-1:0',
   'GPT-OSS 20B', 'openai', 'converse', 'text',
   '{streaming,tools,reasoning,system_prompt}',
   128000, 32768, 0.07, 0.30, null, null, 3, 5,
   '{chat,classification,extraction,bulk}',
   'Smaller OpenAI open-weight model. Very cheap with basic reasoning.',
   true, false, false, false)

on conflict (slug) do update set
  bedrock_id                 = excluded.bedrock_id,
  display_name               = excluded.display_name,
  provider                   = excluded.provider,
  api                        = excluded.api,
  modality                   = excluded.modality,
  capabilities               = excluded.capabilities,
  context_window             = excluded.context_window,
  max_output_tokens          = excluded.max_output_tokens,
  input_per_1m               = excluded.input_per_1m,
  output_per_1m              = excluded.output_per_1m,
  cache_read_per_1m          = excluded.cache_read_per_1m,
  cache_write_per_1m         = excluded.cache_write_per_1m,
  intelligence               = excluded.intelligence,
  speed                      = excluded.speed,
  tasks                      = excluded.tasks,
  description                = excluded.description,
  enabled                    = excluded.enabled,
  requires_inference_profile = excluded.requires_inference_profile,
  supports_prompt_cache      = excluded.supports_prompt_cache,
  deprecated                 = excluded.deprecated;

-- Mistral Large 2 remains prefix-free on-demand; keep it current but not
-- deprecated, as a non-profile fallback if profiles are ever unavailable.
update public.models
   set deprecated = false, enabled = true
 where slug = 'mistral-large-2';

-- Embedding models are unchanged and still current.
update public.models
   set deprecated = false, enabled = true, requires_inference_profile = false
 where modality = 'embedding';

-- ---------------------------------------------------------------------------
-- Hide deprecated models from the public catalog.
--
-- CREATE OR REPLACE VIEW cannot reorder or remove columns, so `deprecated` is
-- appended rather than placed with the other metadata.
-- ---------------------------------------------------------------------------
create or replace view public.model_pricing
with (security_invoker = false)
as
select
  m.slug,
  m.display_name,
  m.provider,
  m.api,
  m.modality,
  m.capabilities,
  m.context_window,
  m.max_output_tokens,
  m.tasks,
  m.description,
  round(m.input_per_1m  * cfg.markup, 6) as input_per_1m,
  round(m.output_per_1m * cfg.markup, 6) as output_per_1m,
  round(m.cache_read_per_1m  * cfg.markup, 6) as cache_read_per_1m,
  round(m.cache_write_per_1m * cfg.markup, 6) as cache_write_per_1m,
  m.intelligence,
  m.speed,
  m.requires_inference_profile,
  m.supports_prompt_cache,
  m.deprecated
from public.models m
cross join public.pricing_config cfg
where m.enabled = true
  and not m.deprecated          -- superseded models stay resolvable, not listed
  and cfg.id = true;

grant select on public.model_pricing to anon, authenticated;
