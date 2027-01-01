import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OnEvent } from '@nestjs/event-emitter';
import { DataSource, Raw } from 'typeorm';
import { CatalogProduct } from '../catalog-import/entities/catalog-product.entity.js';
import type { EbayAspect } from '../channels/ebay/ebay-api.types.js';
import {
  ITEM_SPECIFICS_KEY,
  SPECIFIC_COLUMNS,
} from '../channels/ebay/ebay-listing-aspects.util.js';
import { EbayTaxonomyApiService } from '../channels/ebay/ebay-taxonomy-api.service.js';
import {
  ANTHROPIC_SHEET_MODEL,
  AnthropicBillingError,
  AnthropicService,
  answerJson,
} from '../common/anthropic/anthropic.service.js';
import { normalizeBrand } from '../common/openai/listing-guards.js';
import { ListingRecord } from '../listings/listing-record.entity.js';
import { StorageService } from '../storage/storage.service.js';
import { MOTORS_TREE, PhotoDraftsService, addVehicles } from './photo-drafts.service.js';
import type { PhotoFacts } from './photo-facts.js';
import { CONDITIONS, PhotoListingsService } from './photo-listings.service.js';
import {
  GENERIC_CATEGORY,
  NO_LISTED_VEHICLE,
  VEHICLES_NOT_CHECKED,
  anySamePart,
  choosePrice,
  composeTitle,
  marketCategory,
  partKey,
  readinessGaps,
  samePart,
  shippingProfileFor,
  sisterMakes,
  votedCategory,
  type MarketListing,
  type PhotoItem,
  type PhotoVehicle,
} from './photo-listings.rules.js';
import { issuedKey } from './pipeline-sheet.js';
import { SET_PRODUCTION_DAYS } from './production-days.js';
import {
  MARKET_DAYS,
  parseVehicleText,
  vehicleText,
  withoutWholeModels,
  type SheetDraft,
} from './sheet-draft.js';
import {
  FINISH_PROMPT,
  FINISH_SCHEMA,
  askedAspects,
  checkedSpecifics,
  finishedDescription,
  missingSpecifics,
  ownSpecifics,
  plainText,
  sheetItem,
  splitVehicles,
  withoutRemoved,
  type FinishAnswer,
} from './sheet-finish.js';
import {
  SHEET_FINISH,
  aboutThePart,
  hasField,
  personCells,
  typedSku,
  type SheetFinish,
  type SheetRow,
} from './sheet.js';

/** Photos shown to Claude, and their longest side: enough to see what the part is. */
const PHOTOS = 4;
const PHOTO_SIZE = 1024;

interface FinishRow {
  id: string;
  sku: string | null;
  data: SheetRow;
  folder_ids: string[];
  before: { product?: { mpn?: string | null; title?: string | null } } | null;
  finish: Kept | null;
}

interface FolderFacts {
  folder_id: string;
  facts: PhotoFacts[];
  drafts: SheetDraft[] | null;
  issued: Record<string, Record<string, string>>;
}

interface Category {
  categoryId: string;
  categoryName: string | null;
}

/** What was paid for: a retried job or the same row uploaded again does not ask again. */
interface Kept {
  answer: FinishAnswer;
  category: Category | null;
  market: MarketListing[];
}

/**
 * Uploaded sheets become finished listings: the person's cells, the photos, the
 * eBay listings of the number, eBay's category rules and its vehicle list go to
 * Claude Sonnet, and code checks and writes the answer. It runs inside the
 * pipeline job, after the import and before "completed". A row it cannot do
 * keeps what the pipeline made of it, and goes on to the optimizer and the PC.
 */
@Injectable()
export class SheetFinishService {
  private readonly logger = new Logger(SheetFinishService.name);
  private readonly enabled: boolean;
  private readonly parallel: number;
  private readonly maxRows: number;

  constructor(
    config: ConfigService,
    private readonly db: DataSource,
    private readonly listings: PhotoListingsService,
    private readonly drafts: PhotoDraftsService,
    private readonly claude: AnthropicService,
    private readonly taxonomy: EbayTaxonomyApiService,
    private readonly storage: StorageService,
  ) {
    this.enabled = config.get<string>('SHEET_FINISH', 'on') !== 'off' && claude.isConfigured();
    this.parallel = Math.max(1, Number(config.get('SHEET_FINISH_PARALLEL')) || 5);
    this.maxRows = Math.max(1, Number(config.get('SHEET_FINISH_MAX_ROWS')) || 1000);
  }

  @OnEvent(SHEET_FINISH)
  async finish({ jobId, marketplace, progress }: SheetFinish): Promise<void> {
    // Titles, specifics and vehicles here are those of eBay US.
    if (!this.enabled || (marketplace && marketplace !== 'US')) return;
    try {
      const rows = await this.db.query<FinishRow[]>(
        `SELECT id, sku, data, folder_ids, before, finish FROM photo_sheet_rows
          WHERE pipeline_job_id = $1 AND status IN ('waiting', 'queued') ORDER BY row_no LIMIT $2`,
        [jobId, this.maxRows],
      );
      if (!rows.length) return;
      const started = Date.now();
      const waiting = [...rows];
      let done = 0;
      let failed = 0;
      let stopped = false;
      await progress(0, rows.length);
      await Promise.all(
        Array.from({ length: this.parallel }, async () => {
          for (let row = waiting.shift(); row && !stopped; row = waiting.shift()) {
            try {
              await this.finishRow(jobId, row);
            } catch (err) {
              failed++;
              stopped ||= err instanceof AnthropicBillingError;
              this.logger.warn(
                `Row ${row.data.rowNo} (${row.sku ?? row.data.partNumber}) keeps the pipeline's listing: ${(err as Error).message}`,
              );
            }
            await progress(++done, rows.length).catch(() => undefined);
          }
        }),
      );
      await this.closeFolders(jobId);
      this.logger.log(
        `Job ${jobId}: ${done - failed} of ${rows.length} rows finished in ${Math.round((Date.now() - started) / 1000)} s`,
      );
    } catch (err) {
      // The import is saved; a problem here must not fail the job.
      this.logger.error(`Job ${jobId}: rows not finished: ${(err as Error).message}`);
    }
  }

  private async finishRow(jobId: string, row: FinishRow): Promise<void> {
    const sheet = row.data;
    const product = await this.product(jobId, row);
    if (!product) throw new Error('the pipeline saved no product for it');

    const { draft, facts, issued } = await this.folder(row);
    const person = personCells(sheet, issued);
    const theirs = (field: Parameters<typeof hasField>[1]) => hasField(person, field);
    const base = sheetItem(draft?.item ?? null, sheet, person);
    base.sku = product.sku;
    base.partNumber ??= product.mpn;
    const numbers = [base.partNumber, ...base.otherPartNumbers];

    const market = row.finish?.market ?? (await this.market(draft, base.partNumber));
    // Vehicles written another way than ours are read by Claude, nothing is removed then.
    const readable = sheet.vehicles.length > 0 || !sheet.cells['Fits Vehicles'];
    const removedFrom =
      theirs('fits') && readable ? parseVehicleText(issued?.['Fits Vehicles']) : [];
    const settled = withoutRemoved(
      (await this.listings.vehiclesFor(numbers, market)).vehicles,
      removedFrom,
      sheet.vehicles,
    );
    const known = addVehicles(sheet.vehicles.length ? sheet.vehicles : base.vehicles, settled);

    const fixed = sheet.categoryId && theirs('categoryId') ? sheet.categoryId : null;
    const options = row.finish ? [] : await this.categories(base, market);
    const first: Category | null = fixed
      ? { categoryId: fixed, categoryName: options.find((o) => o.categoryId === fixed)?.categoryName ?? sheet.cells['eBay Category'] ?? null }
      : (marketCategory(base, market) ??
        votedCategory(market) ??
        options.find((o) => o.categoryId === draft?.categoryId) ??
        options[0] ??
        null);

    const urls = await this.photoLinks(product, row, draft, theirs('images') ? null : issued);
    const models = await this.listings.modelYears(makesOf(base, known));
    const input = {
      person: aboutThePart(person),
      machine: aboutThePart(
        Object.fromEntries(Object.entries(sheet.cells).filter(([heading]) => !(heading in person))),
      ),
      partNumber: base.partNumber,
      facts: facts.map(({ sku: _sku, skuOptions: _options, photoIds: _photos, ...rest }) => rest),
      donor: donorOf(sheet, base),
      settled,
      listings: market.map(({ seller: _seller, ...listing }) => listing),
      ours: await this.siblings(numbers, product.sku!),
      models,
      categories: options,
    };
    const kept: Kept =
      row.finish ?? { ...(await this.ask(input, first, Boolean(fixed), urls)), market };
    if (!row.finish) {
      await this.db.query(`UPDATE photo_sheet_rows SET finish = $2::jsonb WHERE id = $1`, [
        row.id,
        JSON.stringify(kept),
      ]);
    }
    const { answer, category } = kept;

    // ── What the person wrote stays; the rest is Claude's, checked. ──
    const item: PhotoItem = {
      ...base,
      partName: theirs('partName') ? base.partName : (answer.partName ?? base.partName),
      position: theirs('position') ? base.position : (answer.position ?? base.position),
      brand: theirs('brand') ? base.brand : (answer.brand ?? base.brand),
      packedWeightKg: sheet.weightKg ?? answer.packedWeightKg ?? base.packedWeightKg,
      comparableIds: answer.comparableIds,
    };
    item.brand = item.brand ? normalizeBrand(item.brand) : null;

    const [sure, unsure] = splitVehicles(
      withoutRemoved(answer.vehicles, removedFrom, sheet.vehicles),
      known,
      market,
      numbers,
    );
    const years = withoutWholeModels(sure, models, known);
    const checked = await this.listings.checkVehicles(addVehicles(known, years.vehicles));
    item.vehicles = checked.vehicles.slice(0, checked.known);
    const unknown = checked.vehicles.slice(checked.known);

    const aspects = category ? await this.aspects(category.categoryId) : [];
    const evidence = JSON.stringify({ ...input, models: undefined, categories: undefined });
    const own = checkedSpecifics(
      Object.entries(ownSpecifics(item, aspects)).map(([name, values]) => ({ name, values })),
      aspects,
      evidence,
    );
    const written = ownNames(theirs);
    const specifics = {
      ...own,
      ...checkedSpecifics(answer.specifics, aspects, evidence),
      ...Object.fromEntries(Object.entries(own).filter(([name]) => written.has(name))),
    };

    const title = (theirs('title') && sheet.title) || composeTitle(item);
    const ownText =
      sheet.description && (!issued || 'Listing Description' in person)
        ? plainText(sheet.description)
        : null;
    const chosen = choosePrice(market, item.comparableIds, item.partNumber);
    const price = sheet.price ?? (Number(product.price) || chosen.price);
    const before = row.before?.product;

    const gaps = readinessGaps({
      title,
      photoCount: urls.length,
      categoryId: category?.categoryId ?? null,
      descriptionText: ownText ?? answer.overview,
      problems: answer.problems,
    });
    if (!item.brand) gaps.push('Brand not known');
    if (!item.partName) gaps.push('Part not identified');
    if (category?.categoryId === GENERIC_CATEGORY) gaps.push('The eBay category is a catch-all one');
    if (!item.vehicles.length) {
      gaps.push(
        checked.unavailable
          ? VEHICLES_NOT_CHECKED
          : unknown.length
            ? NO_LISTED_VEHICLE
            : 'No vehicle found',
      );
    }
    gaps.push(...missingSpecifics(aspects, specifics, item).map((name) => `eBay needs "${name}"`));
    if (before?.mpn && !anySamePart([before.mpn], numbers)) {
      gaps.push(`This SKU was "${before.title}" (${before.mpn}) before the upload`);
    }
    // Not again what the listing already has.
    const open = unsure.filter(
      (v) =>
        !item.vehicles.some(
          (k) =>
            k.make === v.make && k.model === v.model && k.yearFrom <= v.yearFrom && k.yearTo >= v.yearTo,
        ),
    );
    const notes = [
      ...(unknown.length && item.vehicles.length
        ? [`Not in eBay's vehicle list: ${vehicleText(unknown)}`]
        : []),
      ...(years.whole.length ? [`Check the years of ${vehicleText(years.whole)}`] : []),
      ...(open.length ? [`May also fit: ${vehicleText(open)}`] : []),
    ];

    const listingId = await this.save({
      jobId,
      product,
      isNew: !before,
      item,
      title,
      description: finishedDescription({ title, item, answer, ownText, specifics }),
      category,
      specifics,
      fitment: checked.accepted,
      price,
      urls,
      gaps,
      notes,
      weightGiven: Boolean(sheet.weightKg),
    });
    this.listings.syncPimSoon(product.id);
    await this.listings.closeSheetRow(row.id, 'done', [...gaps, ...notes]);
    await this.report(row, item, market, {
      outcome: before ? 'existing' : 'created',
      reasons: gaps,
      title,
      productId: product.id,
      listingId,
    });
  }

  // ─── Evidence ────────────────────────────────────────────────

  private product(jobId: string, row: FinishRow): Promise<CatalogProduct | null> {
    const repo = this.db.getRepository(CatalogProduct);
    // Never by part number when a SKU was typed: another unit may have the number.
    const sku = typedSku(row.data);
    return sku
      ? repo.findOneBy({ sku: Raw((column) => `upper(${column}) = :sku`, { sku }), pipelineJobId: jobId })
      : repo.findOneBy({
          pipelineJobId: jobId,
          mpnNormalized: (row.data.partNumber ?? '').toLowerCase().replace(/[\s-]/g, ''),
        });
  }

  /** The draft this row was downloaded from, and what the download said. */
  private async folder(row: FinishRow): Promise<{
    draft: SheetDraft | null;
    facts: PhotoFacts[];
    issued: Record<string, string> | null;
  }> {
    const folders = row.folder_ids.length
      ? await this.db.query<FolderFacts[]>(
          `SELECT folder_id, facts, drafts, issued FROM photo_folder_stickers WHERE folder_id = ANY($1)`,
          [row.folder_ids],
        )
      : [];
    const drafts = folders.flatMap((f) => f.drafts ?? []);
    const draft =
      drafts.find((d) => row.sku && d.item.sku === row.sku) ??
      drafts.find((d) => !d.item.sku && samePart(d.item.partNumber, row.data.partNumber ?? '')) ??
      // The person typed the SKU, or corrected it: the folder has one item only.
      (drafts.length === 1 ? drafts[0] : null);
    const facts = folders
      .flatMap((f) => f.facts ?? [])
      .filter((f) => !draft?.item.sku || !f.sku || f.sku === draft.item.sku);
    const keys = [
      issuedKey(row.sku, row.data.partNumber),
      ...(draft ? [issuedKey(draft.item.sku, draft.item.partNumber), issuedKey(null, draft.item.partNumber)] : []),
      issuedKey(null, row.data.partNumber),
    ];
    const issued =
      keys.flatMap((key) => folders.map((f) => f.issued?.[key])).find(Boolean) ?? null;
    return { draft, facts, issued };
  }

  private async market(draft: SheetDraft | null, partNumber: string | null) {
    if (!partNumber) return [];
    const age = draft?.marketAt ? Date.now() - Date.parse(draft.marketAt) : Infinity;
    const same = samePart(draft?.item.partNumber, partNumber);
    if (draft && same && age < MARKET_DAYS * 86_400_000) return draft.market;
    if (await this.listings.canSearch()) return this.listings.searchEbay(partNumber);
    return draft && same ? draft.market : [];
  }

  /** Our other items with the number; their vehicles were often copied. */
  private siblings(numbers: Array<string | null>, sku: string) {
    return this.db.query<Array<{ title: string; category: string | null }>>(
      `SELECT title, category_name AS category FROM catalog_products
        WHERE coalesce(vertical, 'automotive') = 'automotive'
          AND mpn_normalized = ANY($1) AND sku <> $2
        ORDER BY "createdAt" DESC LIMIT 5`,
      [
        [
          ...new Set(
            numbers.flatMap((n) => [partKey(n), (n ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')]),
          ),
        ].filter((key) => key.length >= 5),
        sku,
      ],
    );
  }

  /** The categories other sellers use for this number, then eBay's own suggestions. */
  private async categories(item: PhotoItem, market: MarketListing[]): Promise<Category[]> {
    const found = new Map<string, Category & { listings?: number }>();
    for (const { categoryId, categoryName } of market) {
      if (!categoryId || categoryId === GENERIC_CATEGORY) continue;
      const seen = found.get(categoryId);
      found.set(categoryId, { categoryId, categoryName, listings: (seen?.listings ?? 0) + 1 });
    }
    const suggested = await this.drafts.suggested(item.partName);
    if (suggested && !found.has(suggested.categoryId)) found.set(suggested.categoryId, suggested);
    return [...found.values()].sort(
      (a: { listings?: number }, b: { listings?: number }) => (b.listings ?? 0) - (a.listings ?? 0),
    ).slice(0, 8);
  }

  private aspects(categoryId: string): Promise<EbayAspect[]> {
    return this.taxonomy.getItemAspectsForCategory(categoryId, MOTORS_TREE);
  }

  /**
   * The photos of the listing; those of the folder when the sheet brought none.
   * A sheet has the photos of its days only: older ones of the item are added,
   * unless a person changed the photos (`issued` is null then).
   */
  private async photoLinks(
    product: CatalogProduct,
    row: FinishRow,
    draft: SheetDraft | null,
    issued: Record<string, string> | null,
  ): Promise<string[]> {
    const own = product.imageUrls ?? [];
    if ((own.length && !issued) || !draft || !row.folder_ids.length) return own;
    const found = await Promise.all(
      row.folder_ids.map((id) => this.listings.photoUrls(id, draft.item.photoIds)),
    );
    const key = (url: string) => this.storage.keyFromUrl(url) ?? url;
    const inSheet = new Set((issued?.['Image URLs'] ?? '').split('|').filter(Boolean).map(key));
    const more = found.flat().filter((url) => !own.length || !inSheet.has(key(url)));
    return [...new Set([...own, ...more])].slice(0, 24);
  }

  // ─── Claude ──────────────────────────────────────────────────

  /**
   * One question; a second one when Claude moves the item to another category,
   * because that one asks for other specifics.
   */
  private async ask(
    input: Record<string, unknown> & { categories: Category[] },
    category: Category | null,
    fixed: boolean,
    urls: string[],
  ): Promise<Omit<Kept, 'market'>> {
    const images = (
      await Promise.all(
        urls
          .slice(0, PHOTOS)
          .map((url) => this.storage.keyFromUrl(url))
          .filter((key): key is string => Boolean(key))
          .map((key) => this.drafts.photo(key, key, PHOTO_SIZE)),
      )
    ).filter((image) => image !== null);
    const question = async (chosen: Category | null, settled: boolean) =>
      answerJson(
        await this.claude.create({
          model: ANTHROPIC_SHEET_MODEL,
          max_tokens: 12_000,
          system: FINISH_PROMPT,
          jsonSchema: FINISH_SCHEMA,
          messages: [
            {
              role: 'user',
              content: [
                ...images.map((image) => ({
                  type: 'image' as const,
                  source: {
                    type: 'base64' as const,
                    media_type: 'image/jpeg' as const,
                    data: image.data,
                  },
                })),
                {
                  type: 'text',
                  text: JSON.stringify({
                    ...input,
                    category: chosen,
                    categoryFixed: settled,
                    aspects: chosen ? askedAspects(await this.aspects(chosen.categoryId)) : [],
                  }),
                },
              ],
            },
          ],
        }),
      ) as FinishAnswer;

    const answer = await question(category, fixed);
    const other = input.categories.find((c) => c.categoryId === answer.categoryId);
    if (fixed || !other || other.categoryId === category?.categoryId) return { answer, category };
    return { answer: await question(other, true), category: other };
  }

  // ─── Writing ─────────────────────────────────────────────────

  /** Changes our records only; a listing that is live on eBay stays as it is there. */
  private async save(next: {
    jobId: string;
    product: CatalogProduct;
    isNew: boolean;
    item: PhotoItem;
    title: string;
    description: string;
    category: Category | null;
    specifics: Record<string, string[]>;
    fitment: Record<string, unknown>[];
    price: number;
    urls: string[];
    gaps: string[];
    notes: string[];
    weightGiven: boolean;
  }): Promise<string | undefined> {
    const { product, item, title, description, category, gaps } = next;
    // Of an older product nothing that is known gets blanked.
    const known = (values: Record<string, unknown>) =>
      next.isNew
        ? values
        : Object.fromEntries(
            Object.entries(values).filter(([, v]) => v !== null && v !== undefined && v !== ''),
          );
    const [conditionId, conditionLabel] = CONDITIONS[item.condition];
    const oem = [item.partNumber, ...item.otherPartNumbers].filter(Boolean).join(', ') || null;
    const placement = next.specifics['Placement on Vehicle']?.join(', ') ?? item.position;
    const shared = {
      title,
      description,
      categoryId: category?.categoryId ?? null,
      categoryName: category?.categoryName ?? null,
      conditionId,
      conditionLabel,
      weight: item.packedWeightKg,
      countryOfOrigin: next.specifics['Country of Origin']?.[0] ?? item.countryOfOrigin,
    };
    const profile =
      item.packedWeightKg && !next.weightGiven ? shippingProfileFor(item.packedWeightKg) : null;
    const columns = known({
      ...shared,
      titleNormalized: title.toLowerCase(),
      optimizedTitle: title,
      optimizedDescription: description,
      mpn: item.partNumber,
      mpnNormalized: item.partNumber?.toLowerCase().replace(/[\s-]/g, '') ?? null,
      brand: item.brand,
      brandNormalized: item.brand?.toLowerCase() ?? null,
      partType: item.partName,
      placement,
      material: next.specifics.Material?.join(', ') ?? item.material,
      features: next.specifics.Features?.join(', ') ?? (item.features.join(', ') || null),
      oemPartNumber: oem,
      fitmentData: next.fitment.length ? next.fitment : null,
      fitmentRows: next.fitment.length ? next.fitment : null,
      fitmentStatus: next.fitment.length ? 'validated' : next.isNew ? 'pending' : null,
      donorMake: item.vehicles[0]?.make ?? null,
      donorModel: item.vehicles[0]?.model ?? null,
    });
    const after = { ...product, ...columns } as unknown as Record<string, unknown>;
    return this.db.transaction(async (m) => {
      await m.getRepository(CatalogProduct).update(product.id, {
        ...columns,
        price: next.price,
        ...(profile ? { shippingProfile: profile } : {}),
        ...(next.urls.length ? { imageUrls: next.urls } : {}),
        optimizationStatus: 'completed',
        optimizedAt: new Date(),
        optimizationPayload: {
          validationStatus: gaps.length ? 'review' : 'pass',
          categoryId: category?.categoryId ?? null,
          categoryName: category?.categoryName ?? null,
          title,
        },
        optimizationWarnings: [...gaps, ...next.notes].map((message) => ({ message })),
        manualReview: gaps.length > 0,
        verticalAttributes: {
          ...(product.verticalAttributes ?? {}),
          [ITEM_SPECIFICS_KEY]: next.specifics,
          _sheetFinish: {
            jobId: next.jobId,
            at: new Date().toISOString(),
            columns: Object.fromEntries(
              Object.values(SPECIFIC_COLUMNS).map((column) => [column, after[column] ?? null]),
            ),
          },
        },
      } as never);
      const repo = m.getRepository(ListingRecord);
      const rows = (
        await repo.findBy({ customLabelSku: product.sku!, marketplace: 'US' })
      ).filter((l) => !l.deletedAt);
      for (const listing of rows) {
        await repo.update(listing.id, {
          ...known({
            ...shared,
            cBrand: item.brand,
            cType: item.partName,
            cPlacement: placement,
            cMaterial: after.material,
            cFeatures: after.features,
            cManufacturerPartNumber: item.partNumber,
            cOeOemPartNumber: oem,
            extractedMake: item.vehicles[0]?.make ?? null,
            extractedModel: item.vehicles[0]?.model ?? null,
          }),
          startPrice: next.price.toFixed(2),
          startPriceNum: next.price,
          ...(profile ? { shippingProfileName: profile } : {}),
          ...(next.urls.length ? { itemPhotoUrl: next.urls.join('|') } : {}),
          // Keeps the server's other AI enrichment off a finished listing.
          enrichmentStage: 'completed',
          ...(['draft', 'ready'].includes(listing.status) && !listing.ebayListingId
            ? { status: gaps.length ? 'draft' : 'ready' }
            : {}),
        } as never);
      }
      return rows[0]?.id;
    });
  }

  /** Shows the row on the Photo listings page with the folder it came from. */
  private async report(
    row: FinishRow,
    item: PhotoItem,
    market: MarketListing[],
    result: Parameters<PhotoListingsService['record']>[2],
  ): Promise<void> {
    const [job] = await this.db.query<Array<{ id: string }>>(
      `SELECT id FROM photo_listing_jobs WHERE folder_id = ANY($1) ORDER BY updated_at DESC LIMIT 1`,
      [row.folder_ids],
    );
    if (!job) return;
    await this.db.query(`DELETE FROM photo_listing_items WHERE job_id = $1 AND sku = $2`, [
      job.id,
      item.sku,
    ]);
    await this.listings.record(job.id, { item, market }, result);
    await this.db
      .query(`${SET_PRODUCTION_DAYS} WHERE i.job_id = $1`, [job.id])
      .catch((err: Error) => this.logger.warn(`No studio day for ${item.sku}: ${err.message}`));
  }

  /** Folders whose rows are all done need no second pass on the PC. */
  private async closeFolders(jobId: string): Promise<void> {
    await this.db.query(
      `UPDATE photo_listing_jobs j SET status = 'done', claim_token = NULL, error = NULL, updated_at = now()
        WHERE j.status = 'queued'
          AND EXISTS (SELECT 1 FROM photo_sheet_rows s
                       WHERE s.pipeline_job_id = $1 AND s.folder_ids @> ARRAY[j.folder_id])
          AND NOT EXISTS (SELECT 1 FROM photo_sheet_rows s
                           WHERE s.folder_ids @> ARRAY[j.folder_id] AND s.status IN ('waiting', 'queued'))`,
      [jobId],
    );
  }
}

/** Specifics whose value is a cell the person wrote. */
function ownNames(theirs: (field: 'color' | 'material' | 'countryOfOrigin' | 'features' | 'otherPartNumbers') => boolean) {
  return new Set([
    ...(theirs('color') ? ['Color'] : []),
    ...(theirs('material') ? ['Material'] : []),
    ...(theirs('countryOfOrigin') ? ['Country of Origin', 'Country/Region of Manufacture'] : []),
    ...(theirs('features') ? ['Features'] : []),
    ...(theirs('otherPartNumbers') ? ['OE/OEM Part Number'] : []),
  ]);
}

/** Every make whose cars may carry the part, for eBay's model names. */
function makesOf(item: PhotoItem, vehicles: PhotoVehicle[]): string[] {
  return [...new Set([item.brand, ...vehicles.map((v) => v.make)].flatMap((make) => sisterMakes(make)))];
}

/** The car a sheet of another origin names in words, such as "2014 Audi A6". */
function donorOf(sheet: SheetRow, item: PhotoItem): string | null {
  const [car] = sheet.vehicles;
  return car ? vehicleText([car]) : (item.vehicles[0] && vehicleText([item.vehicles[0]])) || null;
}

