import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import {
  ANTHROPIC_MODEL,
  AnthropicService,
} from '../anthropic/anthropic.service.js';
import type {
  OpenAiChatRequest,
  OpenAiChatResponse,
  OpenAiEmbeddingRequest,
  OpenAiEmbeddingResponse,
} from './openai.types.js';
import { estimateCost } from './openai.types.js';

/**
 * OpenAiService — Central AI client (OpenRouter-compatible) with rate-limit awareness.
 *
 * Provides:
 *  - Chat completions (text + vision via MiniMax M3)
 *  - Embeddings (currently unused)
 *  - Automatic retry with exponential backoff on rate limits
 *  - Cost tracking per call
 *  - Configurable model selection
 *
 * All AI interactions across the app should go through this service,
 * NOT through the `openai` package directly.
 */
@Injectable()
export class OpenAiService implements OnModuleInit {
  private readonly logger = new Logger(OpenAiService.name);
  private client!: OpenAI;
  private baseURL!: string;

  /** Default models (overridable per-call) */
  private chatModel: string;
  private embeddingModel: string;
  private visionDetail: 'low' | 'auto' | 'high';

  /** Rate-limit tracking */
  private rateLimitRemainingRequests = Infinity;
  private rateLimitRemainingTokens = Infinity;
  private rateLimitResetMs = 0;

  /** Cumulative cost tracker (resets on app restart) */
  private sessionCostUsd = 0;
  private sessionCostByLane = new Map<string, number>();

  constructor(
    private readonly config: ConfigService,
    @Optional() private readonly anthropic?: AnthropicService,
  ) {
    this.chatModel =
      this.config.get<string>('OPENAI_MODEL_DEFAULT') ||
      this.config.get<string>('OPENAI_CHAT_MODEL', 'openai/gpt-4.1-mini');
    this.embeddingModel = this.config.get<string>(
      'OPENAI_EMBEDDING_MODEL',
      'text-embedding-3-small',
    );
    const detail = this.config.get<string>('OPENAI_VISION_DETAIL', 'auto');
    this.visionDetail = detail === 'low' || detail === 'high' ? detail : 'auto';

    // Built here, not in onModuleInit(): BullMQ workers can start pulling
    // queued jobs the moment the process boots, before all onModuleInit
    // hooks finish. If those jobs call chat() before this ran, this.client
    // was undefined and the whole request failed with a bare TypeError that
    // the retry classifier treats as a non-retriable bug (permanent fail,
    // zero retries) — see PERMANENT_MARKERS in enrichment-retry.service.ts.
    const apiKey = this.config.get<string>('OPENAI_API_KEY', '');
    const baseURL = this.config.get<string>(
      'OPENAI_BASE_URL',
      'https://openrouter.ai/api/v1',
    );
    this.client = new OpenAI({
      apiKey,
      baseURL,
      maxRetries: 0,
      timeout: Number(this.config.get('OPENAI_TIMEOUT_MS', '120000')),
      defaultHeaders: {
        'HTTP-Referer': 'https://app.omnicoreholding.com',
        'X-Title': 'Omni Core',
      },
    });
    this.baseURL = baseURL;
  }

  onModuleInit() {
    const apiKey = this.config.get<string>('OPENAI_API_KEY', '');
    if (!apiKey) {
      this.logger.warn(
        'OPENAI_API_KEY not set — AI calls will fail. Set the env var to enable AI features.',
      );
    }
    this.logger.log(
      `AI client initialized (baseURL=${this.baseURL}, chat=${this.chatModel}, embed=${this.embeddingModel})`,
    );
  }

  // ──────────────────────────── Chat Completions ──────────────────

  /**
   * Execute a chat completion request.
   * Supports text-only and vision (with imageUrls).
   */
  async chat(req: OpenAiChatRequest): Promise<OpenAiChatResponse> {
    if (
      req.listingText &&
      !req.imageUrls?.length &&
      !req.webSearch &&
      this.anthropic?.isConfigured()
    )
      return this.chatListingText(req, this.anthropic);

    const model = req.model ?? this.chatModel;
    const temperature = req.temperature ?? 0.2;
    const startMs = Date.now();

    // Build messages
    const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
      { role: 'system', content: req.systemPrompt },
    ];

    // Build user content (text + optional images)
    if (req.imageUrls?.length) {
      const content: OpenAI.Chat.Completions.ChatCompletionContentPart[] = [
        { type: 'text', text: req.userPrompt },
        ...req.imageUrls.map((url) => ({
          type: 'image_url' as const,
          image_url: {
            url,
            detail: req.imageDetail ?? this.visionDetail,
          },
        })),
      ];
      messages.push({ role: 'user', content });
    } else {
      messages.push({ role: 'user', content: req.userPrompt });
    }

    const request = {
        model,
        messages,
        temperature,
        // An omitted limit can reserve the provider's full 65k output budget.
        max_tokens:
          typeof req.maxTokens === 'number' &&
          Number.isFinite(req.maxTokens) && req.maxTokens > 0
            ? Math.floor(req.maxTokens)
            : 4096,
        ...(req.jsonMode ? { response_format: { type: 'json_object' } } : {}),
        ...(req.webSearch
          ? {
              tools: [
                {
                  type: 'openrouter:web_search',
                  parameters: {
                    engine: req.webSearchOptions?.engine ?? 'exa',
                    max_results: req.webSearchOptions?.maxResults ?? 5,
                    max_uses: req.webSearchOptions?.maxUses ?? 2,
                    max_total_results:
                      req.webSearchOptions?.maxTotalResults ?? 10,
                    search_context_size:
                      req.webSearchOptions?.searchContextSize ?? 'medium',
                    ...(req.webSearchOptions?.allowedDomains?.length
                      ? {
                          allowed_domains:
                            req.webSearchOptions.allowedDomains,
                        }
                      : {}),
                  },
                },
              ],
            }
          : {}),
        ...(req.reasoningEffort
          ? { reasoning_effort: req.reasoningEffort }
          : {}),
      };

    const response = await this.callWithRetry(() =>
      this.client.chat.completions.create(
        request as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
      ),
    );

    const latencyMs = Date.now() - startMs;
    const choice = response.choices?.[0];
    if (!choice) {
      const upstreamError = (response as { error?: { message?: string } })
        ?.error?.message;
      throw new Error(
        `AI response missing choices (possible upstream refusal/error): ${upstreamError ?? 'empty choices array'}`,
      );
    }
    const rawContent = choice.message?.content ?? '';
    const usage = response.usage;

    const promptTokens = usage?.prompt_tokens ?? 0;
    const completionTokens = usage?.completion_tokens ?? 0;
    const totalTokens = promptTokens + completionTokens;
    const webSearchRequests = Number(
      (
        usage as unknown as {
          server_tool_use?: { web_search_requests?: number };
        }
      )?.server_tool_use?.web_search_requests ?? 0,
    );
    const citations = req.webSearch
      ? this.extractWebCitations(choice.message)
      : [];
    const cost =
      estimateCost(model, promptTokens, completionTokens) +
      // OEM fitment lookups pin OpenRouter web search to Exa ($0.007/query).
      webSearchRequests * 0.007;
    this.sessionCostUsd += cost;
    const laneKey = req.costLane ?? model;
    this.sessionCostByLane.set(
      laneKey,
      (this.sessionCostByLane.get(laneKey) ?? 0) + cost,
    );

    // Parse content
    let content: unknown = rawContent;
    if (req.jsonMode) {
      try {
        content = JSON.parse(rawContent);
      } catch {
        this.logger.warn('Failed to parse JSON response from AI model');
      }
    }

    return {
      content,
      rawContent,
      model,
      finishReason: choice.finish_reason ?? 'unknown',
      usage: { promptTokens, completionTokens, totalTokens },
      latencyMs,
      estimatedCostUsd: cost,
      ...(citations.length > 0 ? { citations } : {}),
      ...(req.webSearch ? { webSearchRequests } : {}),
    };
  }

  /**
   * Listing text on the pinned Claude model. A failure is thrown, never
   * answered by another model: the operator chose this one.
   */
  private async chatListingText(
    req: OpenAiChatRequest,
    anthropic: AnthropicService,
  ): Promise<OpenAiChatResponse> {
    const startMs = Date.now();
    const response = await anthropic.create({
      system: req.jsonMode
        ? `${req.systemPrompt}\n\nReply with one JSON object only: no code fence, no other text.`
        : req.systemPrompt,
      messages: [{ role: 'user', content: req.userPrompt }],
      // Thinking counts against this limit, so leave room above the text.
      max_tokens: (req.maxTokens ?? 4096) + 8000,
    });
    if (
      response.stop_reason === 'refusal' ||
      response.stop_reason === 'max_tokens'
    )
      throw new Error(`AI response not usable (${response.stop_reason})`);

    const rawContent = response.content
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('')
      .trim()
      .replace(/^```(?:json)?\s*|\s*```$/g, '');
    let content: unknown = rawContent;
    if (req.jsonMode) {
      try {
        content = JSON.parse(rawContent);
      } catch {
        this.logger.warn('Failed to parse JSON response from AI model');
      }
    }

    const promptTokens = response.usage.input_tokens;
    const completionTokens = response.usage.output_tokens;
    const cost = estimateCost(ANTHROPIC_MODEL, promptTokens, completionTokens);
    this.sessionCostUsd += cost;
    const laneKey = req.costLane ?? ANTHROPIC_MODEL;
    this.sessionCostByLane.set(
      laneKey,
      (this.sessionCostByLane.get(laneKey) ?? 0) + cost,
    );

    return {
      content,
      rawContent,
      model: ANTHROPIC_MODEL,
      finishReason: response.stop_reason ?? 'unknown',
      usage: {
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
      },
      latencyMs: Date.now() - startMs,
      estimatedCostUsd: cost,
    };
  }

  private extractWebCitations(message: unknown) {
    if (!message || typeof message !== 'object') return [];
    const metadata = message as {
      annotations?: Array<Record<string, unknown>>;
      citations?: Array<Record<string, unknown>>;
    };
    const entries = [
      ...(Array.isArray(metadata.annotations) ? metadata.annotations : []),
      ...(Array.isArray(metadata.citations) ? metadata.citations : []),
    ];
    const citations = new Map<
      string,
      { url: string; title?: string; content?: string }
    >();

    for (const entry of entries) {
      const raw =
        entry['url_citation'] && typeof entry['url_citation'] === 'object'
          ? (entry['url_citation'] as Record<string, unknown>)
          : entry;
      const url = typeof raw['url'] === 'string' ? raw['url'].trim() : '';
      if (!/^https?:\/\//i.test(url)) continue;
      citations.set(url, {
        url,
        ...(typeof raw['title'] === 'string' ? { title: raw['title'] } : {}),
        ...(typeof raw['content'] === 'string'
          ? { content: raw['content'] }
          : {}),
      });
    }
    return [...citations.values()];
  }

  // ──────────────────────────── Embeddings ─────────────────────────

  /**
   * Generate embeddings for one or more text inputs.
   * NOTE: MiniMax M3 does not support embeddings. This endpoint will
   * only work if OPENAI_EMBEDDING_MODEL points to a compatible provider.
   */
  async embed(req: OpenAiEmbeddingRequest): Promise<OpenAiEmbeddingResponse> {
    const model = req.model ?? this.embeddingModel;

    const response = await this.callWithRetry(() =>
      this.client.embeddings.create({
        model,
        input: req.inputs,
      }),
    );

    const totalTokens = response.usage?.total_tokens ?? 0;
    const cost = estimateCost(model, totalTokens, 0);
    this.sessionCostUsd += cost;

    return {
      embeddings: response.data.map((d) => d.embedding),
      model,
      usage: { promptTokens: totalTokens, completionTokens: 0, totalTokens },
      estimatedCostUsd: cost,
    };
  }

  // ──────────────────────────── Cost Tracking ──────────────────────

  /**
   * Get the cumulative cost for this session.
   */
  getSessionCost(): number {
    return Math.round(this.sessionCostUsd * 10000) / 10000;
  }

  getSessionCostByLane(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [lane, cost] of this.sessionCostByLane) {
      out[lane] = Math.round(cost * 10000) / 10000;
    }
    return out;
  }

  /**
   * Get current rate-limit status.
   */
  getRateLimitStatus() {
    return {
      remainingRequests: this.rateLimitRemainingRequests,
      remainingTokens: this.rateLimitRemainingTokens,
      resetMs: this.rateLimitResetMs,
    };
  }

  // ──────────────────────────── Retry Logic ────────────────────────

  /**
   * Retry wrapper with exponential backoff for rate limit (429) errors.
   * Max 3 retries with 1s, 4s, 16s delays.
   */
  private async callWithRetry<T>(
    fn: () => Promise<T>,
    attempt = 0,
  ): Promise<T> {
    const maxRetries = 3;
    try {
      const result = await fn();

      this.rateLimitRemainingRequests = Infinity;
      this.rateLimitResetMs = 0;

      return result;
    } catch (err: any) {
      const status = err?.status ?? err?.response?.status;
      const isRateLimit = status === 429;
      const isServerError = status >= 500 && status < 600;

      if ((isRateLimit || isServerError) && attempt < maxRetries) {
        const delayMs = Math.pow(4, attempt) * 1000; // 1s, 4s, 16s
        this.logger.warn(
          `AI ${isRateLimit ? 'rate-limited' : 'server error'} (attempt ${attempt + 1}/${maxRetries}), retrying in ${delayMs}ms`,
        );

        if (isRateLimit) {
          this.rateLimitRemainingRequests = 0;
          this.rateLimitResetMs = Date.now() + delayMs;
        }

        await this.sleep(delayMs);
        return this.callWithRetry(fn, attempt + 1);
      }

      throw err;
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
