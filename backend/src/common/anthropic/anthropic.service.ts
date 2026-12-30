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
/**
 * The one exception (operator, 2026-12-30): rows of a sheet uploaded in the
 * pipeline are finished with Sonnet, also at medium effort.
 */
export const ANTHROPIC_SHEET_MODEL = 'claude-sonnet-5-6';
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
  /** Only for finishing an uploaded sheet; everything else runs on Haiku. */
  model?: typeof ANTHROPIC_SHEET_MODEL;
};

/** The JSON in a finished answer; throws when Claude stopped for another reason. */
export function answerJson(message: Anthropic.Message): unknown {
  if (message.stop_reason !== 'end_turn') {
    throw new Error(`Claude stopped early (${message.stop_reason})`);
  }
  // With web search the answer is the last text block.
  const text = message.content.filter((b) => b.type === 'text').at(-1)?.text ?? '';
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('Claude did not answer in JSON');
  return JSON.parse(text.slice(start, end + 1)) as unknown;
}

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
   * One Messages call on the pinned model (or Sonnet for uploaded sheets). With `jsonSchema` the reply is
   * constrained to that schema; when the API refuses the schema together with
   * the request's tools, the call is repeated without it and the caller
   * validates the JSON text itself.
   */
  async create(req: AnthropicMessageRequest): Promise<Anthropic.Message> {
    const { jsonSchema, model, ...rest } = req;
    const client = this.get();
    const base: Anthropic.MessageCreateParamsNonStreaming = {
      ...rest,
      model: model ?? ANTHROPIC_MODEL,
      output_config: { effort: ANTHROPIC_EFFORT },
    };
    try {
      if (jsonSchema) {
        try {
          const constrained: Anthropic.MessageCreateParamsNonStreaming = {
            ...base,
            output_config: {
              effort: ANTHROPIC_EFFORT,
              format: { type: 'json_schema', schema: jsonSchema },
            },
          };
          const answer = await this.loop(client, constrained);
          // Sonnet 5.6 says so when its JSON missed the schema; asking again can work.
          return (answer.stop_reason as string) === 'schema_enforcement_failed'
            ? await this.loop(client, constrained)
            : answer;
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
