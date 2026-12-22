/**
 * Shared OpenAI type definitions used across all modules.
 */

// ──────────────────────────── Request Types ────────────────────────

export interface OpenAiChatRequest {
  /** System prompt / instruction */
  systemPrompt: string;
  /** User prompt / content */
  userPrompt: string;
  /** Images to include (Vision) */
  imageUrls?: string[];
  /** Vision detail level (default from OPENAI_VISION_DETAIL env, usually auto) */
  imageDetail?: 'low' | 'auto' | 'high';
  /** Model override (default from config) */
  model?: string;
  /** Temperature 0-2 (default 0.2) */
  temperature?: number;
  /** Max tokens in response */
  maxTokens?: number;
  /** Whether to request JSON mode */
  jsonMode?: boolean;
  /**
   * Listing text (enrichment). Goes to Claude Haiku 5.5 at medium effort when
   * ANTHROPIC_API_KEY is set; `model` and `temperature` are then ignored.
   */
  listingText?: boolean;
  /** Enable OpenRouter's cited web-search server tool for grounded lookups. */
  webSearch?: boolean;
  /** Per-request web-search limits; omit to use the shared defaults. */
  webSearchOptions?: {
    engine?: 'exa' | 'auto';
    maxResults?: number;
    maxUses?: number;
    maxTotalResults?: number;
    searchContextSize?: 'low' | 'medium' | 'high';
    allowedDomains?: string[];
  };
  /** Cap reasoning on evidence-extraction calls that do not need long analysis. */
  reasoningEffort?: 'minimal' | 'low' | 'medium' | 'high';
  /** Optional metadata for logging */
  metadata?: Record<string, unknown>;
  /** Lane label for per-lane session cost tracking */
  costLane?: string;
}

export interface OpenAiEmbeddingRequest {
  /** Input text(s) to embed */
  inputs: string[];
  /** Model override (default text-embedding-3-small) */
  model?: string;
}

// ──────────────────────────── Response Types ───────────────────────

export interface OpenAiChatResponse {
  /** Parsed content (string or JSON object) */
  content: unknown;
  /** Raw string content from the model */
  rawContent: string;
  /** Model used */
  model: string;
  /** Finish reason */
  finishReason: string;
  /** Token usage */
  usage: OpenAiUsage;
  /** Latency in milliseconds */
  latencyMs: number;
  /** Estimated cost in USD */
  estimatedCostUsd: number;
  /** Cited web sources returned when web search was enabled. */
  citations?: OpenAiWebCitation[];
  /** Number of server-side web searches reported by the provider. */
  webSearchRequests?: number;
}

export interface OpenAiWebCitation {
  url: string;
  title?: string;
  content?: string;
}

export interface OpenAiEmbeddingResponse {
  /** Embedding vectors */
  embeddings: number[][];
  /** Model used */
  model: string;
  /** Token usage */
  usage: OpenAiUsage;
  /** Estimated cost in USD */
  estimatedCostUsd: number;
}

export interface OpenAiUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

// ──────────────────────────── Queue Types ──────────────────────────

export type OpenAiJobPriority = 'critical' | 'high' | 'normal' | 'low';

export interface OpenAiQueueJob {
  /** Unique job ID for dedup */
  jobId: string;
  /** The chat request payload */
  request: OpenAiChatRequest;
  /** Priority level */
  priority: OpenAiJobPriority;
  /** Callback event name (EventEmitter2) */
  callbackEvent?: string;
  /** Maximum retries */
  maxRetries?: number;
  /** Caller context for logging */
  callerContext?: string;
}

export interface OpenAiQueueResult {
  jobId: string;
  success: boolean;
  response?: OpenAiChatResponse;
  error?: string;
  retryCount: number;
}

// ──────────────────────────── Prompt Template Types ────────────────

export interface PromptTemplate {
  /** Template name/key */
  name: string;
  /** System prompt with {{variable}} placeholders */
  systemPrompt: string;
  /** User prompt with {{variable}} placeholders */
  userPrompt: string;
  /** Whether this prompt requires JSON mode */
  jsonMode: boolean;
  /** Recommended temperature */
  temperature: number;
  /** Optional max tokens override */
  maxTokens?: number;
}

// ──────────────────────────── Cost Estimation ──────────────────────

/**
 * GPT-4o pricing (as of 2024):
 *  Input: $2.50 / 1M tokens
 *  Output: $10.00 / 1M tokens
 *
 * GPT-4o-mini pricing:
 *  Input: $0.15 / 1M tokens
 *  Output: $0.60 / 1M tokens
 */
export const OPENAI_PRICING: Record<string, { input: number; output: number }> =
  {
    // Production enrichment lanes (OpenRouter catalog pricing)
    'openai/gpt-4.1-mini': { input: 0.4, output: 1.6 },
    'openai/gpt-6-luna': { input: 0.1, output: 0.5 },
    // OpenRouter GPT-5.6 Luna used by the B&I image intake pilot.
    'openai/gpt-5.6-luna': { input: 0.2, output: 1.2 },
    'openai/gpt-5.6-luna-20260709': { input: 0.2, output: 1.2 },
    'google/gemini-2.5-flash': { input: 0.3, output: 2.5 },
    // Title/part verification lane — verify against OpenRouter's live rate
    // card before relying on this for real budgeting; 3.1 is preview-tier
    // and may not resolve on OpenRouter yet, hence the 2.5 fallback below.
    'google/gemini-3.1-flash-lite': { input: 0.25, output: 1.5 },
    'google/gemini-2.5-flash-lite': { input: 0.1, output: 0.4 },
    // Fashion vision fallback (Jev-selected 2026-10-07)
    'google/gemma-4-31b-it': { input: 0.09, output: 0.34 },
    'deepseek/deepseek-chat-v3-0324': { input: 0.27, output: 1.1 },
    'openai/gpt-4o-mini': { input: 0.15, output: 0.6 },
    // MiniMax M3 via OpenRouter (legacy default; vision is ~2x)
    'minimax/minimax-m3': { input: 0.3, output: 1.2 },

    // Legacy OpenAI models
    'gpt-5.4': { input: 2.5, output: 10.0 },
    'gpt-4o': { input: 2.5, output: 10.0 },
    'gpt-4o-mini': { input: 0.15, output: 0.6 },
    'gpt-4-turbo': { input: 10.0, output: 30.0 },
    'text-embedding-3-small': { input: 0.02, output: 0 },
    'text-embedding-3-large': { input: 0.13, output: 0 },
  };

export function estimateCost(
  model: string,
  promptTokens: number,
  completionTokens: number,
): number {
  // Anthropic API price for prompts under 100K tokens.
  if (model === 'claude-haiku-5-5')
    return (promptTokens * 0.1 + completionTokens * 0.5) / 1_000_000;
  const pricing =
    OPENAI_PRICING[model] ?? OPENAI_PRICING['openai/gpt-4.1-mini'];
  return (
    (promptTokens / 1_000_000) * pricing.input +
    (completionTokens / 1_000_000) * pricing.output
  );
}
