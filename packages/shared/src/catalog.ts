/**
 * Model catalog.
 *
 * `slug` is the stable, public-facing model name our customers use in the
 * `model` field of an OpenAI-compatible request. `bedrockId` is what we send
 * upstream. Keeping these separate means we can repoint a slug at a new
 * Bedrock revision (or a different region's inference profile) without
 * breaking a single customer integration.
 *
 * REGION PORTABILITY: every id here is a plain on-demand model id with NO geo
 * prefix, so it resolves in any region that offers the model. Cross-region
 * inference profiles (`us.`/`eu.`/`apac.`) are deliberately avoided: the prefix
 * is part of the identifier and pins the model to one geography, so a `us.` id
 * simply fails in eu-north-1. Claude 4.x and Amazon Nova are profile-only and
 * are therefore absent — they live in the `models` table disabled, ready to be
 * enabled if you move to a US region.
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
  // ---------------------------------------------------------------- Anthropic
  {
    slug: "claude-3-5-sonnet",
    bedrockId: "anthropic.claude-3-5-sonnet-20241022-v2:0",
    displayName: "Claude 3.5 Sonnet",
    provider: "anthropic",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "tools", "vision", "system_prompt", "json_mode"],
    contextWindow: 200_000,
    maxOutputTokens: 8_192,
    inputPer1M: 3.0,
    outputPer1M: 15.0,
    intelligence: 5,
    speed: 4,
    tasks: ["chat", "coding", "agents", "reasoning", "rag", "vision", "extraction"],
    description:
      "Strongest prefix-free model for coding and tool use. 200K context.",
    requiresInferenceProfile: false,
    supportsPromptCache: true,
  },
  {
    slug: "claude-3-5-haiku",
    bedrockId: "anthropic.claude-3-5-haiku-20241022-v1:0",
    displayName: "Claude 3.5 Haiku",
    provider: "anthropic",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "tools", "system_prompt", "json_mode"],
    contextWindow: 200_000,
    maxOutputTokens: 8_192,
    inputPer1M: 0.8,
    outputPer1M: 4.0,
    intelligence: 3,
    speed: 5,
    tasks: ["chat", "summarization", "classification", "extraction", "bulk", "rag"],
    description:
      "Fast and inexpensive. The default pick for high-volume production traffic.",
    requiresInferenceProfile: false,
    supportsPromptCache: true,
  },
  {
    slug: "claude-3-haiku",
    bedrockId: "anthropic.claude-3-haiku-20240307-v1:0",
    displayName: "Claude 3 Haiku",
    provider: "anthropic",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "tools", "vision", "system_prompt"],
    contextWindow: 200_000,
    maxOutputTokens: 4_096,
    inputPer1M: 0.25,
    outputPer1M: 1.25,
    intelligence: 2,
    speed: 5,
    tasks: ["chat", "classification", "extraction", "bulk", "translation", "vision"],
    description: "Cheapest Claude. Widest regional availability of any model here.",
    requiresInferenceProfile: false,
    supportsPromptCache: true,
  },
  {
    slug: "claude-3-opus",
    bedrockId: "anthropic.claude-3-opus-20240229-v1:0",
    displayName: "Claude 3 Opus",
    provider: "anthropic",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "tools", "vision", "system_prompt"],
    contextWindow: 200_000,
    maxOutputTokens: 4_096,
    inputPer1M: 15.0,
    outputPer1M: 75.0,
    intelligence: 4,
    speed: 2,
    tasks: ["reasoning", "coding", "creative", "agents"],
    description: "High capability, high cost, limited regions. Use selectively.",
    requiresInferenceProfile: false,
    supportsPromptCache: true,
  },

  // --------------------------------------------------------------- Meta Llama
  {
    slug: "llama-3-70b",
    bedrockId: "meta.llama3-70b-instruct-v1:0",
    displayName: "Llama 3 70B Instruct",
    provider: "meta",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "system_prompt"],
    contextWindow: 8_192,
    maxOutputTokens: 4_096,
    inputPer1M: 2.65,
    outputPer1M: 3.5,
    intelligence: 4,
    speed: 4,
    tasks: ["chat", "coding", "summarization", "translation"],
    description: "Capable open-weight model. Short 8K context.",
    requiresInferenceProfile: false,
  },
  {
    slug: "llama-3-8b",
    bedrockId: "meta.llama3-8b-instruct-v1:0",
    displayName: "Llama 3 8B Instruct",
    provider: "meta",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "system_prompt"],
    contextWindow: 8_192,
    maxOutputTokens: 4_096,
    inputPer1M: 0.3,
    outputPer1M: 0.6,
    intelligence: 2,
    speed: 5,
    tasks: ["chat", "classification", "bulk"],
    description: "Small, fast, cheap open-weight baseline.",
    requiresInferenceProfile: false,
  },

  // ------------------------------------------------------------------- Mistral
  {
    slug: "mistral-large-2",
    bedrockId: "mistral.mistral-large-2407-v1:0",
    displayName: "Mistral Large 2",
    provider: "mistral",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "tools", "system_prompt", "json_mode"],
    contextWindow: 128_000,
    maxOutputTokens: 8_192,
    inputPer1M: 2.0,
    outputPer1M: 6.0,
    intelligence: 4,
    speed: 3,
    tasks: ["chat", "coding", "translation", "agents", "reasoning"],
    description: "Excellent multilingual coverage and code generation.",
    requiresInferenceProfile: false,
  },
  {
    slug: "mistral-small",
    bedrockId: "mistral.mistral-small-2402-v1:0",
    displayName: "Mistral Small",
    provider: "mistral",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "tools", "system_prompt", "json_mode"],
    contextWindow: 32_000,
    maxOutputTokens: 8_192,
    inputPer1M: 1.0,
    outputPer1M: 3.0,
    intelligence: 3,
    speed: 5,
    tasks: ["chat", "classification", "translation", "extraction"],
    description: "Low-latency multilingual model with tool support.",
    requiresInferenceProfile: false,
  },
  {
    slug: "mixtral-8x7b",
    bedrockId: "mistral.mixtral-8x7b-instruct-v0:1",
    displayName: "Mixtral 8x7B Instruct",
    provider: "mistral",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "system_prompt"],
    contextWindow: 32_000,
    maxOutputTokens: 4_096,
    inputPer1M: 0.45,
    outputPer1M: 0.7,
    intelligence: 3,
    speed: 4,
    tasks: ["chat", "coding", "summarization", "translation", "bulk"],
    description: "Mixture-of-experts model with strong price-performance.",
    requiresInferenceProfile: false,
  },

  // -------------------------------------------------------------------- Cohere
  {
    slug: "command-r-plus",
    bedrockId: "cohere.command-r-plus-v1:0",
    displayName: "Command R+",
    provider: "cohere",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "tools", "system_prompt"],
    contextWindow: 128_000,
    maxOutputTokens: 4_096,
    inputPer1M: 3.0,
    outputPer1M: 15.0,
    intelligence: 4,
    speed: 3,
    tasks: ["rag", "agents", "chat", "summarization"],
    description: "Built for RAG and tool use with citation support.",
    requiresInferenceProfile: false,
  },
  {
    slug: "command-r",
    bedrockId: "cohere.command-r-v1:0",
    displayName: "Command R",
    provider: "cohere",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "tools", "system_prompt"],
    contextWindow: 128_000,
    maxOutputTokens: 4_096,
    inputPer1M: 0.5,
    outputPer1M: 1.5,
    intelligence: 3,
    speed: 4,
    tasks: ["rag", "chat", "summarization", "extraction"],
    description: "Cheaper Command variant for retrieval workloads.",
    requiresInferenceProfile: false,
  },

  // -------------------------------------------------------------------- Amazon
  {
    slug: "titan-text-express",
    bedrockId: "amazon.titan-text-express-v1",
    displayName: "Titan Text Express",
    provider: "amazon",
    api: "converse",
    modality: "text",
    capabilities: ["streaming", "system_prompt"],
    contextWindow: 8_192,
    maxOutputTokens: 4_096,
    inputPer1M: 0.2,
    outputPer1M: 0.6,
    intelligence: 2,
    speed: 5,
    tasks: ["chat", "summarization", "classification", "bulk"],
    description: "Amazon first-party text model. Very broad region coverage.",
    requiresInferenceProfile: false,
  },

  // ---------------------------------------------------------------- Embeddings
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
