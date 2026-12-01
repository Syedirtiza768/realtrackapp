import type Anthropic from '@anthropic-ai/sdk';
import { Injectable, Logger } from '@nestjs/common';
import type { CatalogProduct } from '../catalog-import/entities/catalog-product.entity.js';
import type { EbayAspect } from '../channels/ebay/ebay-api.types.js';
import { EbayTaxonomyApiService } from '../channels/ebay/ebay-taxonomy-api.service.js';
import { AnthropicService } from '../common/anthropic/anthropic.service.js';
import type { PipelineImage } from './entities/fashion-publish.entities.js';
import {
  AI_FIX_JSON_SCHEMA,
  AI_FIX_SYSTEM_PROMPT,
  parseAiFixOutput,
  revalidateAspects,
  ruleFixes,
  type AiFixDecision,
} from './fashion-ai-fix.rules.js';
import {
  citationsOf,
  FashionEnrichmentService,
  parseJsonText,
  type EnrichmentOutput,
  type StudioIssue,
} from './fashion-enrichment.service.js';

/** Photos sent to the fixer (the first check already looked at all of them). */
const MAX_FIX_PHOTOS = 8;
/** eBay's top Fashion category; a looked-up category must sit under it. */
const CLOTHING_ROOT = '11450';

export interface AiFixProposal {
  /** One answer per issue sent (rule fixes, then Claude's). */
  decisions: AiFixDecision[];
  /** Category the fixer moved the listing to, with its aspects. */
  category: { id: string; name: string | null; aspects: EbayAspect[] } | null;
  citations: Array<{ url: string; title: string | null }>;
  usage: Record<string, unknown> | null;
}

@Injectable()
export class FashionAiFixService {
  private readonly logger = new Logger(FashionAiFixService.name);

  constructor(
    private readonly anthropic: AnthropicService,
    private readonly enrichment: FashionEnrichmentService,
    private readonly taxonomy: EbayTaxonomyApiService,
  ) {}

  /**
   * Ask Claude to answer each issue. Nothing is written here: the caller
   * applies the high-confidence changes (live runs) or offers them as
   * one-click fixes.
   */
  async propose(input: {
    product: CatalogProduct;
    photos: PipelineImage[];
    aspects: EbayAspect[];
    output: EnrichmentOutput | null;
    issues: StudioIssue[];
    marketplaceId: string;
  }): Promise<AiFixProposal> {
    const { product, issues } = input;
    const rules = ruleFixes(issues);
    const askAi = issues.some((_, n) => !rules.has(n));
    const photos = input.photos.slice(0, MAX_FIX_PHOTOS);
    let decisions: AiFixDecision[] = [];
    let citations: AiFixProposal['citations'] = [];
    let usage: Record<string, unknown> | null = null;
    if (askAi && photos.length) {
      const content = await this.enrichment.buildContent(product, photos, input.aspects, {
        extra: {
          marketplaceId: input.marketplaceId,
          quantity: product.quantity,
          labelReadings: input.output?.labelReadings ?? null,
          earlierCheck: input.output
            ? {
                verdict: input.output.verdict,
                overallConfidence: input.output.overallConfidence,
                authenticity: input.output.authenticity,
                visibleBrands: input.output.visibleBrands.map((b) => b.brand),
              }
            : null,
          issues: issues.map((i, n) => ({
            issue: n,
            code: i.code,
            severity: i.severity,
            field: i.field ?? null,
            message: i.message,
            ...(rules.has(n) ? { alreadyHandled: true } : {}),
          })),
        },
        instruction:
          'Answer every issue number that is not alreadyHandled. Search the web when a price is missing or a brand, model or category needs confirming. Then reply with the JSON object.',
      });
      const tools: Anthropic.ToolUnion[] = this.enrichment.webSearchEnabled()
        ? [{ type: 'web_search_20250305', name: 'web_search', max_uses: 3 }]
        : [];
      const response = await this.anthropic.create({
        max_tokens: 6000,
        system: AI_FIX_SYSTEM_PROMPT,
        messages: [{ role: 'user', content }],
        ...(tools.length ? { tools } : {}),
        jsonSchema: AI_FIX_JSON_SCHEMA,
      });
      if (response.stop_reason === 'refusal') throw new Error('The model declined to fix this listing');
      if (response.stop_reason === 'max_tokens') throw new Error('The fix reply was cut off (max_tokens)');
      const text = response.content
        .filter((b): b is Anthropic.TextBlock => b.type === 'text')
        .map((b) => b.text)
        .join('');
      decisions = parseAiFixOutput(parseJsonText(text), issues, input.aspects, photos).filter(
        (d) => !rules.has(d.issue),
      );
      citations = citationsOf(response);
      usage = response.usage as unknown as Record<string, unknown>;
    }
    decisions = [...rules.values(), ...decisions].sort((a, b) => a.issue - b.issue);

    // A new category: look it up on eBay, then re-check the aspect values of
    // every answer against the new category's aspects.
    let category: AiFixProposal['category'] = null;
    // Looked up for medium answers too, so a person's one-click fix is complete.
    const wanted =
      decisions.find((d) => d.action === 'set' && d.categoryKeywords && d.confidence === 'high') ??
      decisions.find((d) => d.action === 'set' && d.categoryKeywords && d.confidence === 'medium');
    if (wanted?.categoryKeywords) {
      category = await this.lookUpCategory(wanted.categoryKeywords, input.marketplaceId, product.categoryId);
      if (category) wanted.changes.unshift({ field: 'categoryId', value: category.id });
      else wanted.refused.push({ field: 'categoryKeywords', value: wanted.categoryKeywords, why: 'no Fashion category found' });
    }
    // Every aspect value against the category the listing ends up in. A
    // medium-confidence move is only a suggestion, so the other answers keep
    // the current category's aspects.
    for (const d of decisions) {
      if (d.action !== 'set') continue;
      const moved = !!category && (d === wanted || wanted?.confidence === 'high');
      revalidateAspects(d, moved ? category!.aspects : input.aspects, photos, moved ? ' (new category)' : '');
    }
    for (const d of decisions) if (d.action === 'set' && !d.changes.length) d.action = 'none';
    return { decisions, category, citations, usage };
  }

  /** First eBay suggestion for the keywords that is a Fashion leaf category. */
  private async lookUpCategory(keywords: string, marketplaceId: string, current: string | null) {
    try {
      const tree = await this.taxonomy.getDefaultCategoryTreeId(marketplaceId);
      const suggestions = await this.taxonomy.getCategorySuggestions(keywords, tree);
      for (const s of suggestions.slice(0, 3)) {
        const id = s.category?.categoryId;
        if (!id || id === current) continue;
        const ancestors = (s.categoryTreeNodeAncestors ?? []).map((a) => a.categoryId);
        if (ancestors.length && !ancestors.includes(CLOTHING_ROOT)) continue;
        const aspects = await this.enrichment.aspectsFor(id, marketplaceId);
        // A cached suggestion has no ancestors: require clothing aspects instead.
        if (!aspects.length) continue;
        if (!ancestors.length && !aspects.some((a) => /^(department|size|size type)$/i.test(a.localizedAspectName)))
          continue;
        return { id, name: s.category?.categoryName ?? null, aspects };
      }
    } catch (error) {
      this.logger.warn(`Category lookup for "${keywords}" failed: ${error instanceof Error ? error.message : error}`);
    }
    return null;
  }
}
