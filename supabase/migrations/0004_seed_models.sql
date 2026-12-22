-- =============================================================================
-- 0004_seed_models.sql
--
-- Mirrors packages/shared/src/catalog.ts. The gateway reads pricing from THIS
-- table at runtime, so an AWS price change is an UPDATE here, not a redeploy.
-- Regenerate with: pnpm --filter @serve/web gen:models
--
-- Prices are raw AWS Bedrock on-demand USD per 1M tokens (us-east-1).
-- VERIFY against https://aws.amazon.com/bedrock/pricing/ before launch.
-- =============================================================================

insert into public.models (
  slug, bedrock_id, display_name, provider, api, modality, capabilities,
  context_window, max_output_tokens, input_per_1m, output_per_1m,
  cache_read_per_1m, cache_write_per_1m, intelligence, speed, tasks, description
) values
  ('claude-sonnet-4-5', 'us.anthropic.claude-sonnet-4-5-20250929-v1:0',
   'Claude Sonnet 4.5', 'anthropic', 'converse', 'text',
   '{streaming,tools,vision,reasoning,system_prompt,json_mode}',
   200000, 64000, 3.0, 15.0, 0.3, 3.75, 5, 4,
   '{chat,coding,agents,reasoning,rag,vision,extraction}',
   'Best all-round model for coding and agentic workflows. Strong tool use, 200K context.'),

  ('claude-haiku-4-5', 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
   'Claude Haiku 4.5', 'anthropic', 'converse', 'text',
   '{streaming,tools,vision,reasoning,system_prompt,json_mode}',
   200000, 64000, 1.0, 5.0, 0.1, 1.25, 4, 5,
   '{chat,coding,agents,summarization,extraction,rag,vision}',
   'Near-frontier quality at a third of Sonnet''s price. The default pick for production traffic.'),

  ('claude-opus-4-1', 'us.anthropic.claude-opus-4-1-20250805-v1:0',
   'Claude Opus 4.1', 'anthropic', 'converse', 'text',
   '{streaming,tools,vision,reasoning,system_prompt,json_mode}',
   200000, 32000, 15.0, 75.0, 1.5, 18.75, 5, 2,
   '{reasoning,coding,agents,creative}',
   'Maximum capability for hard reasoning. Expensive — use selectively.'),

  ('claude-3-5-haiku', 'us.anthropic.claude-3-5-haiku-20241022-v1:0',
   'Claude 3.5 Haiku', 'anthropic', 'converse', 'text',
   '{streaming,tools,system_prompt,json_mode}',
   200000, 8192, 0.8, 4.0, null, null, 3, 5,
   '{chat,summarization,classification,extraction,bulk}',
   'Cheap, fast, reliable for high-volume structured work.'),

  ('nova-premier', 'us.amazon.nova-premier-v1:0',
   'Amazon Nova Premier', 'amazon', 'converse', 'text',
   '{streaming,tools,vision,system_prompt,json_mode}',
   1000000, 32000, 2.5, 12.5, null, null, 4, 3,
   '{reasoning,rag,agents,vision,summarization}',
   'Amazon''s flagship. 1M context makes it strong for whole-repo or long-doc RAG.'),

  ('nova-pro', 'us.amazon.nova-pro-v1:0',
   'Amazon Nova Pro', 'amazon', 'converse', 'text',
   '{streaming,tools,vision,system_prompt,json_mode}',
   300000, 5120, 0.8, 3.2, null, null, 4, 4,
   '{chat,rag,summarization,vision,extraction,agents}',
   'Balanced multimodal workhorse with a large context window.'),

  ('nova-lite', 'us.amazon.nova-lite-v1:0',
   'Amazon Nova Lite', 'amazon', 'converse', 'text',
   '{streaming,tools,vision,system_prompt,json_mode}',
   300000, 5120, 0.06, 0.24, null, null, 3, 5,
   '{chat,summarization,classification,extraction,vision,bulk}',
   'Very cheap multimodal model. Excellent for bulk classification and tagging.'),

  ('nova-micro', 'us.amazon.nova-micro-v1:0',
   'Amazon Nova Micro', 'amazon', 'converse', 'text',
   '{streaming,tools,system_prompt,json_mode}',
   128000, 5120, 0.035, 0.14, null, null, 2, 5,
   '{classification,extraction,translation,bulk}',
   'Cheapest text model in the catalog. Built for massive-volume simple tasks.'),

  ('llama-3-3-70b', 'us.meta.llama3-3-70b-instruct-v1:0',
   'Llama 3.3 70B Instruct', 'meta', 'converse', 'text',
   '{streaming,tools,system_prompt}',
   128000, 8192, 0.72, 0.72, null, null, 4, 4,
   '{chat,coding,summarization,translation,rag}',
   'Strong open-weight model with symmetric pricing — cheap for output-heavy jobs.'),

  ('llama-3-1-8b', 'us.meta.llama3-1-8b-instruct-v1:0',
   'Llama 3.1 8B Instruct', 'meta', 'converse', 'text',
   '{streaming,system_prompt}',
   128000, 8192, 0.22, 0.22, null, null, 2, 5,
   '{chat,classification,bulk,translation}',
   'Small, fast, open-weight. Good baseline for simple chat.'),

  ('mistral-large-2', 'mistral.mistral-large-2407-v1:0',
   'Mistral Large 2', 'mistral', 'converse', 'text',
   '{streaming,tools,system_prompt,json_mode}',
   128000, 8192, 2.0, 6.0, null, null, 4, 3,
   '{chat,coding,translation,agents,reasoning}',
   'Excellent multilingual coverage and code generation.'),

  ('titan-embed-v2', 'amazon.titan-embed-text-v2:0',
   'Titan Text Embeddings V2', 'amazon', 'invoke', 'embedding',
   '{}', 8192, 0, 0.02, 0, null, null, 3, 5,
   '{rag,search,classification}',
   'Cheap, solid general-purpose embeddings with configurable dimensions.'),

  ('cohere-embed-english-v3', 'cohere.embed-english-v3',
   'Cohere Embed English v3', 'cohere', 'invoke', 'embedding',
   '{}', 512, 0, 0.1, 0, null, null, 4, 5,
   '{rag,search}',
   'Top-tier English retrieval quality with input-type awareness.'),

  ('cohere-embed-multilingual-v3', 'cohere.embed-multilingual-v3',
   'Cohere Embed Multilingual v3', 'cohere', 'invoke', 'embedding',
   '{}', 512, 0, 0.1, 0, null, null, 4, 5,
   '{rag,search,translation}',
   'Retrieval across 100+ languages. Use for non-English RAG.')

on conflict (slug) do update set
  bedrock_id         = excluded.bedrock_id,
  display_name       = excluded.display_name,
  input_per_1m       = excluded.input_per_1m,
  output_per_1m      = excluded.output_per_1m,
  cache_read_per_1m  = excluded.cache_read_per_1m,
  cache_write_per_1m = excluded.cache_write_per_1m,
  capabilities       = excluded.capabilities,
  context_window     = excluded.context_window,
  max_output_tokens  = excluded.max_output_tokens,
  tasks              = excluded.tasks,
  description        = excluded.description;
