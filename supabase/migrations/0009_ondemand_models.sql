-- =============================================================================
-- 0009_ondemand_models.sql
--
-- Reseeds the catalog around models that need NO inference-profile prefix.
--
-- Background: Bedrock exposes models two ways.
--
--   1. On-demand, using the plain model id:
--        mistral.mistral-large-2407-v1:0
--      Works in any region where that model is offered. No prefix.
--
--   2. Cross-region inference profiles, using a geo-prefixed id:
--        us.anthropic.claude-sonnet-4-5-20250929-v1:0
--      Routes across several regions in one geography for throughput and
--      failover. The prefix is part of the identifier, not an option.
--
-- Every Claude 4.x and Amazon Nova model is profile-ONLY — there is no
-- prefix-free id for them. That is why the original seed used `us.`, and also
-- why it could never work outside the US: a `us.` profile does not resolve in
-- eu-north-1, and the EU equivalents cover a smaller model set.
--
-- This migration makes prefix-free on-demand models the default so the catalog
-- works in any Bedrock region, and keeps the profile-only models present but
-- DISABLED so they can be switched on deliberately once a US region and model
-- access are confirmed.
--
-- Run `pnpm check:models` to probe which of these your account and region can
-- actually invoke — availability varies by both, and no seed file can know it.
--
-- PRICING: raw AWS on-demand USD per 1M tokens, us-east-1. Verify against
-- https://aws.amazon.com/bedrock/pricing/ before taking money.
-- =============================================================================

-- Lets the UI and the checker distinguish "needs a geo prefix" from "portable".
alter table public.models
  add column if not exists requires_inference_profile boolean not null default false;

comment on column public.models.requires_inference_profile is
  'True when the model is only reachable via a geo-prefixed cross-region '
  'inference profile (us./eu./apac.), which pins it to that geography.';

-- Mark the originally-seeded profile ids and take them out of circulation.
-- They are kept rather than deleted: usage_events reference model slugs, and the
-- newer Claude models are worth re-enabling once a US region is in use.
update public.models
   set requires_inference_profile = true,
       enabled = false
 where bedrock_id like 'us.%'
    or bedrock_id like 'eu.%'
    or bedrock_id like 'apac.%';

-- ---------------------------------------------------------------------------
-- Prefix-free on-demand models. These resolve by plain id in any region that
-- offers them.
-- ---------------------------------------------------------------------------
insert into public.models (
  slug, bedrock_id, display_name, provider, api, modality, capabilities,
  context_window, max_output_tokens, input_per_1m, output_per_1m,
  cache_read_per_1m, cache_write_per_1m, intelligence, speed, tasks,
  description, enabled, requires_inference_profile
) values
  -- ----------------------------------------------------------- Anthropic
  ('claude-3-5-sonnet', 'anthropic.claude-3-5-sonnet-20241022-v2:0',
   'Claude 3.5 Sonnet', 'anthropic', 'converse', 'text',
   '{streaming,tools,vision,system_prompt,json_mode}',
   200000, 8192, 3.0, 15.0, null, null, 5, 4,
   '{chat,coding,agents,reasoning,rag,vision,extraction}',
   'Strongest prefix-free model for coding and tool use. 200K context.',
   true, false),

  ('claude-3-5-haiku', 'anthropic.claude-3-5-haiku-20241022-v1:0',
   'Claude 3.5 Haiku', 'anthropic', 'converse', 'text',
   '{streaming,tools,system_prompt,json_mode}',
   200000, 8192, 0.8, 4.0, null, null, 3, 5,
   '{chat,summarization,classification,extraction,bulk,rag}',
   'Fast and inexpensive. The default pick for high-volume production traffic.',
   true, false),

  ('claude-3-haiku', 'anthropic.claude-3-haiku-20240307-v1:0',
   'Claude 3 Haiku', 'anthropic', 'converse', 'text',
   '{streaming,tools,vision,system_prompt}',
   200000, 4096, 0.25, 1.25, null, null, 2, 5,
   '{chat,classification,extraction,bulk,translation,vision}',
   'Cheapest Claude. Widest regional availability of any model here.',
   true, false),

  ('claude-3-opus', 'anthropic.claude-3-opus-20240229-v1:0',
   'Claude 3 Opus', 'anthropic', 'converse', 'text',
   '{streaming,tools,vision,system_prompt}',
   200000, 4096, 15.0, 75.0, null, null, 4, 2,
   '{reasoning,coding,creative,agents}',
   'High capability, high cost, limited regions. Use selectively.',
   true, false),

  -- -------------------------------------------------------------- Meta
  ('llama-3-70b', 'meta.llama3-70b-instruct-v1:0',
   'Llama 3 70B Instruct', 'meta', 'converse', 'text',
   '{streaming,system_prompt}',
   8192, 4096, 2.65, 3.50, null, null, 4, 4,
   '{chat,coding,summarization,translation}',
   'Capable open-weight model. Short 8K context.',
   true, false),

  ('llama-3-8b', 'meta.llama3-8b-instruct-v1:0',
   'Llama 3 8B Instruct', 'meta', 'converse', 'text',
   '{streaming,system_prompt}',
   8192, 4096, 0.30, 0.60, null, null, 2, 5,
   '{chat,classification,bulk}',
   'Small, fast, cheap open-weight baseline.',
   true, false),

  -- ------------------------------------------------------------ Mistral
  ('mistral-small', 'mistral.mistral-small-2402-v1:0',
   'Mistral Small', 'mistral', 'converse', 'text',
   '{streaming,tools,system_prompt,json_mode}',
   32000, 8192, 1.0, 3.0, null, null, 3, 5,
   '{chat,classification,translation,extraction}',
   'Low-latency multilingual model with tool support.',
   true, false),

  ('mixtral-8x7b', 'mistral.mixtral-8x7b-instruct-v0:1',
   'Mixtral 8x7B Instruct', 'mistral', 'converse', 'text',
   '{streaming,system_prompt}',
   32000, 4096, 0.45, 0.70, null, null, 3, 4,
   '{chat,coding,summarization,translation,bulk}',
   'Mixture-of-experts model with strong price-performance.',
   true, false),

  -- ------------------------------------------------------------- Cohere
  ('command-r-plus', 'cohere.command-r-plus-v1:0',
   'Command R+', 'cohere', 'converse', 'text',
   '{streaming,tools,system_prompt}',
   128000, 4096, 3.0, 15.0, null, null, 4, 3,
   '{rag,agents,chat,summarization}',
   'Built for RAG and tool use with citation support.',
   true, false),

  ('command-r', 'cohere.command-r-v1:0',
   'Command R', 'cohere', 'converse', 'text',
   '{streaming,tools,system_prompt}',
   128000, 4096, 0.50, 1.50, null, null, 3, 4,
   '{rag,chat,summarization,extraction}',
   'Cheaper Command variant for retrieval workloads.',
   true, false),

  -- ------------------------------------------------------------- Amazon
  ('titan-text-express', 'amazon.titan-text-express-v1',
   'Titan Text Express', 'amazon', 'converse', 'text',
   '{streaming,system_prompt}',
   8192, 4096, 0.20, 0.60, null, null, 2, 5,
   '{chat,summarization,classification,bulk}',
   'Amazon first-party text model. Very broad region coverage.',
   true, false)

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
  requires_inference_profile = excluded.requires_inference_profile;

-- Embedding models already had prefix-free ids; just flag them explicitly.
update public.models
   set requires_inference_profile = false,
       enabled = true
 where slug in ('titan-embed-v2', 'cohere-embed-english-v3',
                'cohere-embed-multilingual-v3');

-- The retail view must expose the flag so the dashboard can explain why a model
-- is unavailable rather than silently omitting it.
--
-- NOTE: CREATE OR REPLACE VIEW can only APPEND columns — existing ones must keep
-- their name, type and position. So `requires_inference_profile` goes last, not
-- in the logical spot next to `api`. Reordering would need a DROP + CREATE,
-- which would cascade to the anon/authenticated grants.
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
  m.requires_inference_profile
from public.models m
cross join public.pricing_config cfg
where m.enabled = true and cfg.id = true;

grant select on public.model_pricing to anon, authenticated;
