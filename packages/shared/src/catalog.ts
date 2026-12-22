/**
 * Model catalog.
 *
 * `slug` is the stable, public-facing model name our customers use in the
 * `model` field of an OpenAI-compatible request. `bedrockId` is what we send
 * upstream. Keeping these separate means we can repoint a slug at a new
 * Bedrock revision (or a different region's inference profile) without
 * breaking a single customer integration.
 *
 * REGION: most ids here are `us.`-prefixed cross-region inference profiles,
 * which resolve only in US regions. That is not a choice — every current model
 * (Claude 4.x, Nova, Llama 4, DeepSeek-R1) is profile-ONLY and has no
 * prefix-free id. The platform therefore runs in us-east-1.
 *
 * `mistral-large-2` and the embedding models are prefix-free on-demand ids,
 * kept deliberately as a fallback for regions without profile support.
 *
 * IDENTIFIERS are canonical Bedrock ids and encode vendor, family, release date
 * and revision, e.g. us.anthropic.claude-sonnet-4-5-20250929-v1:0. The dated id
 * is pinned on purpose: it is the only way to guarantee a customer's output does
 * not shift when a vendor ships a new snapshot.
 *
 * Run `pnpm check:models` to see what your account and region can actually
 * invoke; availability depends on granted model access as well as the region.
 *
 * PRICING WARNING: `inputPer1M` / `outputPer1M` are raw AWS Bedrock on-demand
 * USD prices per 1,000,000 tokens for us-east-1. AWS changes these. They are
 * seeded into the `models` table and the GATEWAY READS PRICING FROM THE
 * DATABASE, not from this file, so you can correct prices without a redeploy.
 * Verify against https://aws.amazon.com/bedrock/pricing/ before going live.
 */

export type Modality = "text" | "image" | "embedding";

export type Capability =
  | "streaming"
  | "tools"
  | "vision"
  | "reasoning"
  | "system_prompt"
  | "json_mode";

/** Broad task buckets used by the recommender. */
export type TaskTag =
  | "chat"
  | "coding"
  | "agents"
  | "reasoning"
  | "summarization"
  | "extraction"
  | "classification"
  | "translation"
  | "creative"
  | "vision"
  | "rag"
  | "bulk"
  | "search";

export interface ModelSpec {
  slug: string;
  bedrockId: string;
  displayName: string;
  provider: string;
  /** Bedrock API family used to invoke it. */
  api: "converse" | "invoke";
  modality: Modality;
  capabilities: Capability[];
  contextWindow: number;
  maxOutputTokens: number;
  /** Raw AWS USD price per 1M input tokens. */
  inputPer1M: number;
  /** Raw AWS USD price per 1M output tokens. 0 for embedding models. */
  outputPer1M: number;
  /** Price per 1M tokens read from Bedrock prompt cache, if supported. */
  cacheReadPer1M?: number;
  cacheWritePer1M?: number;
  /** Subjective 1-5 ratings that drive recommendations. */
  intelligence: number;
  speed: number;
  tasks: TaskTag[];
  description: string;
  /** Region-prefixed cross-region inference profile required. */
  requiresInferenceProfile: boolean;
  /** Whether Bedrock accepts a cachePoint for this model. */
  supportsPromptCache?: boolean;
}

export const MODELS: ModelSpec[] = [
  // ====================================================== Anthropic Claude 4
  {
    slug: "claude-opus-4-1",
    bedrockId: "us.anthropic.claude-opus-4-1-20250805-v1:0",
    displayName: "Claude Opus 4.1",
    provider: "anthropic",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "tools", "vision", "reasoning", "system_prompt", "json_mode"],
    contextWindow: 200000,
    maxOutputTokens: 32000,
    inputPer1M: 15.0,
    outputPer1M: 75.0,
    cacheReadPer1M: 1.5,
    cacheWritePer1M: 18.75,
    intelligence: 5,
    speed: 2,
    tasks: ["reasoning", "coding", "agents", "creative"],
    description:
      "Highest capability in the catalog. Reserve for genuinely hard reasoning.",
    requiresInferenceProfile: true,
    supportsPromptCache: true,
  },
  {
    slug: "claude-sonnet-4-5",
    bedrockId: "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
    displayName: "Claude Sonnet 4.5",
    provider: "anthropic",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "tools", "vision", "reasoning", "system_prompt", "json_mode"],
    contextWindow: 200000,
    maxOutputTokens: 64000,
    inputPer1M: 3.0,
    outputPer1M: 15.0,
    cacheReadPer1M: 0.3,
    cacheWritePer1M: 3.75,
    intelligence: 5,
    speed: 4,
    tasks: ["chat", "coding", "agents", "reasoning", "rag", "vision", "extraction"],
    description:
      "Best all-round model for coding and agentic work. The default for production traffic.",
    requiresInferenceProfile: true,
    supportsPromptCache: true,
  },
  {
    slug: "claude-sonnet-4",
    bedrockId: "us.anthropic.claude-sonnet-4-20250514-v1:0",
    displayName: "Claude Sonnet 4",
    provider: "anthropic",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "tools", "vision", "reasoning", "system_prompt", "json_mode"],
    contextWindow: 200000,
    maxOutputTokens: 64000,
    inputPer1M: 3.0,
    outputPer1M: 15.0,
    cacheReadPer1M: 0.3,
    cacheWritePer1M: 3.75,
    intelligence: 4,
    speed: 4,
    tasks: ["chat", "coding", "agents", "reasoning", "rag", "vision"],
    description:
      "Previous Sonnet generation. Pin this for output stability across a 4.5 upgrade.",
    requiresInferenceProfile: true,
    supportsPromptCache: true,
  },
  {
    slug: "claude-haiku-4-5",
    bedrockId: "us.anthropic.claude-haiku-4-5-20251001-v1:0",
    displayName: "Claude Haiku 4.5",
    provider: "anthropic",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "tools", "vision", "reasoning", "system_prompt", "json_mode"],
    contextWindow: 200000,
    maxOutputTokens: 64000,
    inputPer1M: 1.0,
    outputPer1M: 5.0,
    cacheReadPer1M: 0.1,
    cacheWritePer1M: 1.25,
    intelligence: 4,
    speed: 5,
    tasks: ["chat", "coding", "agents", "summarization", "extraction", "rag", "vision", "bulk"],
    description:
      "Near-frontier quality at a third of Sonnet pricing. Best value at volume.",
    requiresInferenceProfile: true,
    supportsPromptCache: true,
  },
  {
    slug: "claude-3-7-sonnet",
    bedrockId: "us.anthropic.claude-3-7-sonnet-20250219-v1:0",
    displayName: "Claude 3.7 Sonnet",
    provider: "anthropic",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "tools", "vision", "reasoning", "system_prompt", "json_mode"],
    contextWindow: 200000,
    maxOutputTokens: 64000,
    inputPer1M: 3.0,
    outputPer1M: 15.0,
    cacheReadPer1M: 0.3,
    cacheWritePer1M: 3.75,
    intelligence: 4,
    speed: 4,
    tasks: ["chat", "coding", "reasoning", "rag", "vision"],
    description:
      "First Claude with extended thinking. Superseded by Sonnet 4.5 but widely pinned.",
    requiresInferenceProfile: true,
    supportsPromptCache: true,
  },

  // =========================================================== Amazon Nova
  {
    slug: "nova-premier",
    bedrockId: "us.amazon.nova-premier-v1:0",
    displayName: "Amazon Nova Premier",
    provider: "amazon",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "tools", "vision", "system_prompt", "json_mode"],
    contextWindow: 1000000,
    maxOutputTokens: 32000,
    inputPer1M: 2.5,
    outputPer1M: 12.5,
    cacheReadPer1M: undefined,
    cacheWritePer1M: undefined,
    intelligence: 4,
    speed: 3,
    tasks: ["reasoning", "rag", "agents", "vision", "summarization"],
    description:
      "One million token context. For whole-repository or long-document work.",
    requiresInferenceProfile: true,
    supportsPromptCache: false,
  },
  {
    slug: "nova-pro",
    bedrockId: "us.amazon.nova-pro-v1:0",
    displayName: "Amazon Nova Pro",
    provider: "amazon",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "tools", "vision", "system_prompt", "json_mode"],
    contextWindow: 300000,
    maxOutputTokens: 5120,
    inputPer1M: 0.8,
    outputPer1M: 3.2,
    cacheReadPer1M: undefined,
    cacheWritePer1M: undefined,
    intelligence: 4,
    speed: 4,
    tasks: ["chat", "rag", "summarization", "vision", "extraction", "agents"],
    description:
      "Balanced multimodal workhorse with a 300K context window.",
    requiresInferenceProfile: true,
    supportsPromptCache: false,
  },
  {
    slug: "nova-lite",
    bedrockId: "us.amazon.nova-lite-v1:0",
    displayName: "Amazon Nova Lite",
    provider: "amazon",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "tools", "vision", "system_prompt", "json_mode"],
    contextWindow: 300000,
    maxOutputTokens: 5120,
    inputPer1M: 0.06,
    outputPer1M: 0.24,
    cacheReadPer1M: undefined,
    cacheWritePer1M: undefined,
    intelligence: 3,
    speed: 5,
    tasks: ["chat", "summarization", "classification", "extraction", "vision", "bulk"],
    description:
      "Very cheap multimodal model. Excellent for bulk classification.",
    requiresInferenceProfile: true,
    supportsPromptCache: false,
  },
  {
    slug: "nova-micro",
    bedrockId: "us.amazon.nova-micro-v1:0",
    displayName: "Amazon Nova Micro",
    provider: "amazon",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "tools", "system_prompt", "json_mode"],
    contextWindow: 128000,
    maxOutputTokens: 5120,
    inputPer1M: 0.035,
    outputPer1M: 0.14,
    cacheReadPer1M: undefined,
    cacheWritePer1M: undefined,
    intelligence: 2,
    speed: 5,
    tasks: ["classification", "extraction", "translation", "bulk"],
    description:
      "Cheapest text model available. Built for very high volume, simple tasks.",
    requiresInferenceProfile: true,
    supportsPromptCache: false,
  },

  // =========================================================== Meta Llama 4
  {
    slug: "llama-4-maverick",
    bedrockId: "us.meta.llama4-maverick-17b-instruct-v1:0",
    displayName: "Llama 4 Maverick 17B",
    provider: "meta",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "tools", "vision", "system_prompt"],
    contextWindow: 1000000,
    maxOutputTokens: 8192,
    inputPer1M: 0.24,
    outputPer1M: 0.97,
    cacheReadPer1M: undefined,
    cacheWritePer1M: undefined,
    intelligence: 4,
    speed: 4,
    tasks: ["chat", "coding", "rag", "vision", "summarization", "agents"],
    description:
      "Mixture-of-experts with a 1M context at a fraction of frontier pricing.",
    requiresInferenceProfile: true,
    supportsPromptCache: false,
  },
  {
    slug: "llama-4-scout",
    bedrockId: "us.meta.llama4-scout-17b-instruct-v1:0",
    displayName: "Llama 4 Scout 17B",
    provider: "meta",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "tools", "vision", "system_prompt"],
    contextWindow: 3500000,
    maxOutputTokens: 8192,
    inputPer1M: 0.17,
    outputPer1M: 0.66,
    cacheReadPer1M: undefined,
    cacheWritePer1M: undefined,
    intelligence: 3,
    speed: 5,
    tasks: ["chat", "rag", "summarization", "classification", "vision", "bulk"],
    description:
      "Largest context window in the catalog. Cheap long-document processing.",
    requiresInferenceProfile: true,
    supportsPromptCache: false,
  },

  // =============================================================== DeepSeek
  {
    slug: "deepseek-r1",
    bedrockId: "us.deepseek.r1-v1:0",
    displayName: "DeepSeek-R1",
    provider: "deepseek",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "reasoning", "system_prompt"],
    contextWindow: 128000,
    maxOutputTokens: 32768,
    inputPer1M: 1.35,
    outputPer1M: 5.4,
    cacheReadPer1M: undefined,
    cacheWritePer1M: undefined,
    intelligence: 4,
    speed: 2,
    tasks: ["reasoning", "coding", "agents"],
    description:
      "Open reasoning model, strong on maths and code. No tool calling.",
    requiresInferenceProfile: true,
    supportsPromptCache: false,
  },

  // ================================================================ Mistral
  {
    slug: "pixtral-large",
    bedrockId: "us.mistral.pixtral-large-2502-v1:0",
    displayName: "Pixtral Large",
    provider: "mistral",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "tools", "vision", "system_prompt", "json_mode"],
    contextWindow: 128000,
    maxOutputTokens: 8192,
    inputPer1M: 2.0,
    outputPer1M: 6.0,
    cacheReadPer1M: undefined,
    cacheWritePer1M: undefined,
    intelligence: 4,
    speed: 3,
    tasks: ["chat", "coding", "vision", "translation", "agents", "reasoning"],
    description:
      "Mistral flagship multimodal model. Strongest multilingual coverage here.",
    requiresInferenceProfile: true,
    supportsPromptCache: false,
  },
  {
    slug: "mistral-large-2",
    bedrockId: "mistral.mistral-large-2407-v1:0",
    displayName: "Mistral Large 2",
    provider: "mistral",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "tools", "system_prompt", "json_mode"],
    contextWindow: 128000,
    maxOutputTokens: 8192,
    inputPer1M: 2.0,
    outputPer1M: 6.0,
    cacheReadPer1M: undefined,
    cacheWritePer1M: undefined,
    intelligence: 4,
    speed: 3,
    tasks: ["chat", "coding", "translation", "agents", "reasoning"],
    description:
      "Prefix-free on-demand model, usable in regions without inference profiles.",
    requiresInferenceProfile: false,
    supportsPromptCache: false,
  },

  // ================================================= OpenAI open-weight
  {
    slug: "gpt-oss-120b",
    bedrockId: "openai.gpt-oss-120b-1:0",
    displayName: "GPT-OSS 120B",
    provider: "openai",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "tools", "reasoning", "system_prompt"],
    contextWindow: 128000,
    maxOutputTokens: 32768,
    inputPer1M: 0.15,
    outputPer1M: 0.6,
    cacheReadPer1M: undefined,
    cacheWritePer1M: undefined,
    intelligence: 4,
    speed: 4,
    tasks: ["chat", "coding", "reasoning", "agents", "bulk"],
    description:
      "OpenAI open-weight model. Reasoning-capable at a twentieth of Sonnet pricing.",
    requiresInferenceProfile: false,
    supportsPromptCache: false,
  },
  {
    slug: "gpt-oss-20b",
    bedrockId: "openai.gpt-oss-20b-1:0",
    displayName: "GPT-OSS 20B",
    provider: "openai",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "tools", "reasoning", "system_prompt"],
    contextWindow: 128000,
    maxOutputTokens: 32768,
    inputPer1M: 0.07,
    outputPer1M: 0.3,
    cacheReadPer1M: undefined,
    cacheWritePer1M: undefined,
    intelligence: 3,
    speed: 5,
    tasks: ["chat", "classification", "extraction", "bulk"],
    description:
      "Smaller OpenAI open-weight model. Very cheap with basic reasoning.",
    requiresInferenceProfile: false,
    supportsPromptCache: false,
  },

  // ============================================================= Embeddings
  {
    slug: "titan-embed-v2",
    bedrockId: "amazon.titan-embed-text-v2:0",
    displayName: "Titan Text Embeddings V2",
    provider: "amazon",
    api: "invoke",
    modality: "embedding",
    capabilities: [],
    contextWindow: 8_192,
    maxOutputTokens: 0,
    inputPer1M: 0.02,
    outputPer1M: 0,
    intelligence: 3,
    speed: 5,
    tasks: ["rag", "search", "classification"],
    description:
      "Cheap, solid general-purpose embeddings with configurable dimensions.",
    requiresInferenceProfile: false,
  },
  {
    slug: "cohere-embed-english-v3",
    bedrockId: "cohere.embed-english-v3",
    displayName: "Cohere Embed English v3",
    provider: "cohere",
    api: "invoke",
    modality: "embedding",
    capabilities: [],
    contextWindow: 512,
    maxOutputTokens: 0,
    inputPer1M: 0.1,
    outputPer1M: 0,
    intelligence: 4,
    speed: 5,
    tasks: ["rag", "search"],
    description: "Top-tier English retrieval quality with input-type awareness.",
    requiresInferenceProfile: false,
  },
  {
    slug: "cohere-embed-multilingual-v3",
    bedrockId: "cohere.embed-multilingual-v3",
    displayName: "Cohere Embed Multilingual v3",
    provider: "cohere",
    api: "invoke",
    modality: "embedding",
    capabilities: [],
    contextWindow: 512,
    maxOutputTokens: 0,
    inputPer1M: 0.1,
    outputPer1M: 0,
    intelligence: 4,
    speed: 5,
    tasks: ["rag", "search", "translation"],
    description: "Retrieval across 100+ languages. Use for non-English RAG.",
    requiresInferenceProfile: false,
  },
];

const BY_SLUG = new Map(MODELS.map((m) => [m.slug, m]));

export function getModel(slug: string): ModelSpec | undefined {
  return BY_SLUG.get(slug);
}

export function listModels(modality?: Modality): ModelSpec[] {
  return modality ? MODELS.filter((m) => m.modality === modality) : MODELS;
}

/**
 * Accepts either our slug or a raw Bedrock id, so customers migrating from a
 * direct Bedrock integration can paste their existing model ids and have them
 * just work.
 */
export function resolveModel(input: string): ModelSpec | undefined {
  return BY_SLUG.get(input) ?? MODELS.find((m) => m.bedrockId === input);
}
