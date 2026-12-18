import Anthropic from '@anthropic-ai/sdk';
import { Injectable, Logger } from '@nestjs/common';
import { AnthropicService } from '../common/anthropic/anthropic.service.js';
import { PartsSearchService } from '../parts-search/parts-search.service.js';
import { PartsSearchOptionsService } from '../parts-search/parts-search-options.service.js';
import type { PartsSearchQueryDto } from '../parts-search/dto/parts-search-query.dto.js';
import type { PartsSearchResultItem } from '../parts-search/parts-search.types.js';
import { ASSISTANT_TOOLS, HANDOFF_REASONS, type HandoffReason, systemPrompt } from './wati-assistant.prompt.js';
import type { WatiLeadStage } from './entities/wati-conversation.entity.js';

/** One prior message, oldest first. */
export interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface AssistantRunInput {
  /** The connected WATI account's business name and optional part link. */
  businessName: string;
  partLinkTemplate: string | null;
  history: ChatTurn[];
  customerName: string | null;
  customerDetails: Record<string, string>;
  leadStage: WatiLeadStage;
}

export interface AssistantRunResult {
  reply: string;
  handoff: { reason: HandoffReason; summary: string } | null;
  details: Record<string, string>;
  leadStage: WatiLeadStage | null;
  toolCalls: Array<{ name: string; input: unknown; ok: boolean; ms: number }>;
  usage: { input: number; output: number; cacheRead: number };
  /** Claude time per round (ms) and the whole run, to see where a reply's time goes. */
  timings: { claudeMs: number[]; totalMs: number };
}

const MAX_ROUNDS = 6;
const MAX_HISTORY = 30;
const DETAIL_KEYS = ['name', 'vehicle', 'vin', 'city', 'wanted_part', 'quantity'] as const;
const STAGES: WatiLeadStage[] = ['browsing', 'interested', 'ready_to_buy'];

/**
 * The WhatsApp sales assistant: one customer turn through Claude Haiku 5.5
 * (pinned in AnthropicService) with part-search tools. Buyer-facing data only:
 * search goes through PartsSearchService.searchPublic, never the internal
 * PartsBazar360 endpoint.
 */
@Injectable()
export class WatiAssistantService {
  private readonly logger = new Logger(WatiAssistantService.name);

  constructor(
    private readonly anthropic: AnthropicService,
    private readonly partsSearch: PartsSearchService,
    private readonly partsOptions: PartsSearchOptionsService,
  ) {}

  get configured(): boolean {
    return this.anthropic.isConfigured();
  }

  async run(input: AssistantRunInput): Promise<AssistantRunResult> {
    const result: AssistantRunResult = {
      reply: '',
      handoff: null,
      details: {},
      leadStage: null,
      toolCalls: [],
      usage: { input: 0, output: 0, cacheRead: 0 },
      timings: { claudeMs: [], totalMs: 0 },
    };
    const runStarted = Date.now();
    const done = () => {
      result.timings.totalMs = Date.now() - runStarted;
      return result;
    };

    const messages: Anthropic.MessageParam[] = toMessages(input.history);
    // Per-chat facts as a mid-conversation system message keeps the cached
    // system prompt + tools prefix identical for every customer.
    messages.push({
      role: 'system',
      content: contextNote(input),
    } as unknown as Anthropic.MessageParam);

    for (let round = 0; round < MAX_ROUNDS; round++) {
      const claudeStarted = Date.now();
      const response = await this.anthropic.create({
        max_tokens: 4000,
        system: [
          {
            type: 'text',
            text: systemPrompt(input.businessName || 'PartsBazar360'),
            cache_control: { type: 'ephemeral' },
          },
        ],
        tools: ASSISTANT_TOOLS,
        messages,
      });
      result.timings.claudeMs.push(Date.now() - claudeStarted);
      result.usage.input += response.usage.input_tokens ?? 0;
      result.usage.output += response.usage.output_tokens ?? 0;
      result.usage.cacheRead += response.usage.cache_read_input_tokens ?? 0;

      if (response.stop_reason === 'refusal') {
        result.handoff ??= { reason: 'cannot_help', summary: 'The assistant declined this conversation; please review it.' };
        result.reply = '';
        return done();
      }

      const text = response.content
        .filter((block): block is Anthropic.TextBlock => block.type === 'text')
        .map((block) => block.text)
        .join('\n')
        .trim();
      const toolUses = response.content.filter(
        (block): block is Anthropic.ToolUseBlock => block.type === 'tool_use',
      );

      if (response.stop_reason !== 'tool_use' || toolUses.length === 0) {
        result.reply = text;
        return done();
      }

      messages.push({ role: 'assistant', content: response.content });
      // Tool calls of one round run in parallel; results go back in one
      // message, in the order Claude asked for them.
      const toolResults: Anthropic.ToolResultBlockParam[] = await Promise.all(
        toolUses.map(async (use) => {
          const started = Date.now();
          let ok = true;
          let content: string;
          try {
            content = await this.runTool(use.name, (use.input ?? {}) as Record<string, unknown>, result, input);
          } catch (error) {
            ok = false;
            content = `Error: ${(error as Error).message}`.slice(0, 500);
          }
          result.toolCalls.push({ name: use.name, input: use.input, ok, ms: Date.now() - started });
          return { type: 'tool_result' as const, tool_use_id: use.id, content, is_error: !ok };
        }),
      );
      messages.push({ role: 'user', content: toolResults });
    }

    // Ran out of rounds without a final answer: let a person take it.
    result.handoff ??= {
      reason: 'cannot_help',
      summary: 'The assistant could not finish answering; please read the chat.',
    };
    return done();
  }

  private async runTool(
    name: string,
    input: Record<string, unknown>,
    result: AssistantRunResult,
    run: AssistantRunInput,
  ): Promise<string> {
    const link = (id: string) =>
      run.partLinkTemplate ? run.partLinkTemplate.replace('{id}', encodeURIComponent(id)) : undefined;
    switch (name) {
      case 'search_parts':
        return JSON.stringify(await this.searchParts(input, link));
      case 'get_part_details': {
        const id = String(input.part_id ?? '').trim();
        if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) throw new Error('Invalid part id');
        return JSON.stringify(compactDetail(await this.partsSearch.partPublic(id), link(id))).slice(0, 6000);
      }
      case 'decode_vin':
        return JSON.stringify(await this.partsOptions.decodeVin(String(input.vin ?? '')));
      case 'save_customer_details': {
        for (const key of DETAIL_KEYS) {
          const value = input[key];
          if (typeof value === 'string' && value.trim()) result.details[key] = value.trim().slice(0, 200);
        }
        if (STAGES.includes(input.lead_stage as WatiLeadStage)) result.leadStage = input.lead_stage as WatiLeadStage;
        return 'Saved.';
      }
      case 'handoff_to_human': {
        const reason = HANDOFF_REASONS.includes(input.reason as (typeof HANDOFF_REASONS)[number])
          ? (input.reason as HandoffReason)
          : 'cannot_help';
        result.handoff = { reason, summary: String(input.summary ?? '').slice(0, 2000) };
        if (STAGES.includes(input.lead_stage as WatiLeadStage)) result.leadStage = input.lead_stage as WatiLeadStage;
        else if (reason === 'ready_to_buy') result.leadStage = 'ready_to_buy';
        return 'Handed off. A sales specialist will continue in this chat. Tell the customer that, briefly, in their language. Do not ask further questions.';
      }
      default:
        throw new Error(`Unknown tool ${name}`);
    }
  }

  private async searchParts(input: Record<string, unknown>, link: (id: string) => string | undefined) {
    const query = String(input.query ?? '').trim().slice(0, 200);
    if (!query) throw new Error('query is required');
    const make = typeof input.make === 'string' ? input.make.trim() : '';
    const model = typeof input.model === 'string' ? input.model.trim() : '';
    const year = Number.isInteger(input.year) && (input.year as number) >= 1950 && (input.year as number) <= 2049 ? (input.year as number) : undefined;
    const base: PartsSearchQueryDto = {
      q: query,
      pageSize: 24,
      ...(input.in_stock_only === true ? { inStock: true } : {}),
      ...(typeof input.condition === 'string' ? { condition: [input.condition] } : {}),
    };

    // Facet filters must match the catalogue's spelling exactly; when they
    // narrow to nothing, fold the vehicle into the text query instead.
    let response = await this.partsSearch.searchPublic({
      ...base,
      ...(make ? { make: [make] } : {}),
      ...(model ? { model: [model] } : {}),
      ...(year ? { year } : {}),
    });
    let vehicleFilter = Boolean(make || model || year);
    if (vehicleFilter && (response.results ?? []).length === 0) {
      const words = [make, model, year ? String(year) : ''].filter(Boolean);
      const q = words.every((word) => query.toLowerCase().includes(word.toLowerCase()))
        ? query
        : `${query} ${words.join(' ')}`;
      response = await this.partsSearch.searchPublic({ ...base, q: q.slice(0, 200) });
      vehicleFilter = false;
    }
    const results = (response.results ?? []).slice(0, 6).map((item) => compactPart(item, link(item.id)));
    return {
      total: response.pagination?.totalResults ?? results.length,
      vehicleFilterApplied: vehicleFilter,
      corrections: (response.corrections ?? []).map((c) => c.suggestion ?? c.message).slice(0, 3),
      results,
    };
  }
}

function toMessages(history: ChatTurn[]): Anthropic.MessageParam[] {
  const recent = history.slice(-MAX_HISTORY);
  while (recent.length && recent[0].role !== 'user') recent.shift();
  // The request must end on the customer's turn (the context note follows it).
  while (recent.length && recent[recent.length - 1].role !== 'user') recent.pop();
  return recent
    .filter((turn) => turn.text.trim())
    .map((turn) => ({ role: turn.role, content: turn.text }));
}

function contextNote(input: AssistantRunInput): string {
  const known = Object.entries(input.customerDetails)
    .filter(([, value]) => value)
    .map(([key, value]) => `${key}: ${value}`)
    .join('; ');
  return [
    `Today is ${new Date().toISOString().slice(0, 10)}.`,
    input.customerName ? `WhatsApp profile name: ${input.customerName}.` : '',
    known ? `Known about this customer: ${known}.` : 'Nothing saved about this customer yet.',
    `Lead stage so far: ${input.leadStage}.`,
    'Answer the customer’s latest message(s).',
  ]
    .filter(Boolean)
    .join(' ');
}

function range(values: number[] | undefined): string | undefined {
  if (!values?.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[0] === sorted[sorted.length - 1] ? String(sorted[0]) : `${sorted[0]}-${sorted[sorted.length - 1]}`;
}

/** What the model may show a buyer; seller and source fields are left out. */
export function compactPart(item: PartsSearchResultItem, link?: string) {
  const currency = item.currencies?.[0] ?? null;
  return {
    id: item.id,
    title: item.title,
    brand: item.brandDisplay ?? item.brand ?? undefined,
    partType: item.partType ?? undefined,
    partNumber: item.manufacturerPartNumber ?? undefined,
    oemNumbers: item.oemNumbers?.slice(0, 5),
    conditions: item.conditions,
    price:
      item.minPrice == null
        ? undefined
        : item.maxPrice != null && item.maxPrice !== item.minPrice
          ? `${item.minPrice}-${item.maxPrice} ${currency ?? ''}`.trim()
          : `${item.minPrice} ${currency ?? ''}`.trim(),
    inStock: item.inStock,
    offers: item.offerCount,
    fits: {
      makes: item.makes?.slice(0, 5),
      models: item.models?.slice(0, 8),
      years: range(item.years),
      status: item.fitmentStatus ?? undefined,
    },
    link,
  };
}

const DETAIL_DROP = /seller|supplier|source|cost|base|internal|warehouse|sku|vendor|owner|email|phone/i;

/** Part detail with anything seller-, cost- or source-related removed. */
export function compactDetail(part: Record<string, unknown>, link?: string): Record<string, unknown> {
  const clean = (value: unknown, depth: number): unknown => {
    if (depth > 4) return undefined;
    if (Array.isArray(value)) return value.slice(0, 10).map((entry) => clean(entry, depth + 1));
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        if (DETAIL_DROP.test(key) || /image|url|html|description/i.test(key)) continue;
        const cleaned = clean(entry, depth + 1);
        if (cleaned !== undefined && cleaned !== null && cleaned !== '') out[key] = cleaned;
      }
      return out;
    }
    return typeof value === 'string' ? value.slice(0, 300) : value;
  };
  return { ...(clean(part, 0) as Record<string, unknown>), link };
}
