import Anthropic from '@anthropic-ai/sdk';
import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/**
 * The operator's rule (2026-11-27): the Anthropic key is used only with
 * claude-haiku-5-5 at medium effort. An API key cannot be limited to one model,
 * so the pin lives here and is not configurable.
 */
export const ANTHROPIC_MODEL = 'claude-haiku-5-5';
export const ANTHROPIC_EFFORT = 'medium' as const;

/** Billing/credit errors stop a run; the rows stay resumable. */
export class AnthropicBillingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AnthropicBillingError';
  }
}

export type AnthropicMessageRequest = Omit<
  Anthropic.MessageCreateParamsNonStreaming,
  'model' | 'output_config'
> & {
  jsonSchema?: Record<string, unknown>;
};

@Injectable()
export class AnthropicService {
  private readonly logger = new Logger(AnthropicService.name);
  private client: Anthropic | null = null;

  constructor(private readonly config: ConfigService) {}

  isConfigured(): boolean {
    return !!this.config.get<string>('ANTHROPIC_API_KEY')?.trim();
  }

  private get(): Anthropic {
    const apiKey = this.config.get<string>('ANTHROPIC_API_KEY')?.trim();
    if (!apiKey)
      throw new ServiceUnavailableException(
        'ANTHROPIC_API_KEY is not set for the backend, so the Publish Studio AI check cannot run',
      );
    if (!this.client)
      this.client = new Anthropic({ apiKey, maxRetries: 3, timeout: 180_000 });
    return this.client;
  }

  /**
   * One Messages call on the pinned model. With `jsonSchema` the reply is
   * constrained to that schema; when the API refuses the schema together with
   * the request's tools, the call is repeated without it and the caller
   * validates the JSON text itself.
   */
  async create(req: AnthropicMessageRequest): Promise<Anthropic.Message> {
    const { jsonSchema, ...rest } = req;
    const client = this.get();
    const base: Anthropic.MessageCreateParamsNonStreaming = {
      ...rest,
      model: ANTHROPIC_MODEL,
      output_config: { effort: ANTHROPIC_EFFORT },
    };
    try {
      if (jsonSchema) {
        try {
          return await this.loop(client, {
            ...base,
            output_config: {
              effort: ANTHROPIC_EFFORT,
              format: { type: 'json_schema', schema: jsonSchema },
            },
          });
        } catch (error) {
          if (!(error instanceof Anthropic.BadRequestError)) throw error;
          this.logger.warn(
            `Structured output refused (${error.message}); retrying with JSON validated in code`,
          );
        }
      }
      return await this.loop(client, base);
    } catch (error) {
      if (
        error instanceof Anthropic.APIError &&
        (error.status === 402 ||
          /credit balance|billing|insufficient/i.test(error.message))
      )
        throw new AnthropicBillingError(`Anthropic billing: ${error.message}`);
      throw error;
    }
  }

  /** Continue server-tool turns that stop with pause_turn (web search). */
  private async loop(
    client: Anthropic,
    params: Anthropic.MessageCreateParamsNonStreaming,
  ): Promise<Anthropic.Message> {
    const messages = [...params.messages];
    let response: Anthropic.Message | null = null;
    for (let turn = 0; turn < 4; turn++) {
      response = await client.messages.create({ ...params, messages });
      if (response.stop_reason !== 'pause_turn') return response;
      messages.push({ role: 'assistant', content: response.content });
    }
    return response!;
  }
}
