import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, Interval } from '@nestjs/schedule';
import sharp from 'sharp';
import { EbayTaxonomyApiService } from '../channels/ebay/ebay-taxonomy-api.service.js';
import {
  AnthropicBillingError,
  AnthropicService,
  answerJson,
} from '../common/anthropic/anthropic.service.js';
import { StorageService } from '../storage/storage.service.js';
import {
  FolderStickersService,
  type FolderWork,
  type SheetFilter,
} from './folder-stickers.service.js';
import {
  FACTS_PROMPT,
  FACTS_SCHEMA,
  LABEL_PROMPT,
  LABEL_SCHEMA,
  PHOTO_SIZE,
  addFacts,
  readFacts,
  rowPartNumber,
  type PhotoFacts,
  type PhotoImage,
} from './photo-facts.js';
import { readCodes } from './photo-codes.js';
import { PhotoListingsService } from './photo-listings.service.js';
import {
  composeTitle,
  ebayPrice,
  marketCategory,
  sisterMakes,
  votedCategory,
  type MarketListing,
  type PhotoVehicle,
} from './photo-listings.rules.js';
import {
  DRAFT_PROMPT,
  DRAFT_SCHEMA,
  MARKET_DAYS,
  NO_STICKER,
  draftItem,
  draftOf,
  listingNames,
  priceRange,
  withoutWholeModels,
  type SheetDraft,
} from './sheet-draft.js';

/** eBay's category tree for US vehicle parts. */
export const MOTORS_TREE = '100';
const PAUSE_MS = 30 * 60_000;
/** Photos of a folder looked at in one go, newest first; the rest follow in the next. */
const MAX_PHOTOS = 40;
/** Photos still come into the day folders of the last days, mostly after midnight. */
const LATE_DAYS = 3;
/** Measured on 40 folders (2026-12-30): photos and lookup together. */
const COST_PER_FOLDER = 0.0045;

/**
 * Fills the pipeline sheet before anybody opens it: photos are read with Claude
 * Haiku, the part number is looked up on eBay, and the result waits with the
 * folder. Only photos of the days somebody asked for are read: with the button,
 * or by the run at the end of each day.
 */
@Injectable()
export class PhotoDraftsService implements OnModuleInit {
  private readonly logger = new Logger(PhotoDraftsService.name);
  private readonly parallel: number;
  private readonly enabled: boolean;
  private readonly daily: boolean;
  private running = 0;
  private pausedUntil = 0;
  private problem: string | null = null;
  /** Seconds one folder takes, for the time shown to the person waiting. */
  private pace = 26;

  constructor(
    config: ConfigService,
    private readonly folders: FolderStickersService,
    private readonly listings: PhotoListingsService,
    private readonly claude: AnthropicService,
    private readonly storage: StorageService,
    private readonly taxonomy: EbayTaxonomyApiService,
  ) {
    this.parallel = Math.max(1, Number(config.get('PHOTO_DRAFTS_PARALLEL')) || 6);
    this.enabled =
      config.get<string>('PHOTO_DRAFTS', 'on') !== 'off' && this.claude.isConfigured();
    this.daily = config.get<string>('PHOTO_DRAFTS_DAILY', 'on') !== 'off';
  }

  /** The server reads the photos; the PC worker then has nothing to read. */
  isOn(): boolean {
    return this.enabled;
  }

  async onModuleInit(): Promise<void> {
    if (!this.enabled) return;
    await this.folders
      .dropClaims()
      .catch((err: Error) => this.logger.warn(`Open claims stay: ${err.message}`));
  }

  /** Starts as many readers as may run at once; each goes on until nothing is due. */
  @Interval(15_000)
  pump(): void {
    if (!this.enabled || Date.now() < this.pausedUntil) return;
    while (this.running < this.parallel) {
      this.running++;
      void this.reader().finally(() => {
        this.running--;
      });
    }
  }

  /**
   * The day's photos, before anybody asks: they stop coming at about 21:00 in
   * the studio. The later runs take what came after; nothing is read twice.
   */
  @Cron('0 15 0,21,22,23 * * *', { name: 'photo-drafts-daily', timeZone: 'Asia/Karachi' })
  async prepareDay(): Promise<void> {
    if (!this.enabled || !this.daily) return;
    try {
      const day = studioDay(new Date());
      const from = new Date(Date.parse(day.from) - LATE_DAYS * 86_400_000).toISOString();
      const { folders, waiting, cost } = await this.prepare({ from, to: day.to });
      this.logger.log(`Photos up to ${day.day}: ${waiting} of ${folders} folders to read, about $${cost}`);
    } catch (err) {
      this.logger.error(`The day's photos were not queued: ${(err as Error).message}`);
    }
  }

  private async reader(): Promise<void> {
    try {
      while (Date.now() >= this.pausedUntil) {
        const [folder] = await this.folders.claimWork(1, await this.listings.canSearch());
        if (!folder) return;
        const started = Date.now();
        await this.work(folder);
        this.pace = this.pace * 0.9 + ((Date.now() - started) / 1000) * 0.1;
      }
    } catch (err) {
      this.logger.error(`Photo reading stopped: ${(err as Error).message}`);
    }
  }

  private async work(folder: FolderWork): Promise<void> {
    try {
      let facts = folder.facts;
      if (folder.photos.length) {
        const wanted = folder.photos.slice(-MAX_PHOTOS);
        const read = await readFacts(
          folder.name,
          wanted,
          (photo) => this.photo(photo.id, photo.key, PHOTO_SIZE),
          (images, question) => this.askPhotos(images, question),
          (label) => this.readLabel(label),
        );
        // The sticker may be on a missing one: better try again than guess.
        if (read.readIds.length < wanted.length * 0.75) {
          throw new Error(
            `${wanted.length - read.readIds.length} of ${wanted.length} photos could not be opened`,
          );
        }
        facts = addFacts(facts, read.items, folder.readUntil, wanted[0].addedAt);
        await this.folders.saveFacts(
          folder.id,
          // Only these: older photos left out here are handed out again.
          wanted.map((p) => p.id),
          facts,
        );
      }
      if (facts.length && !(await this.listings.canSearch())) {
        return await this.folders.finish(folder.id, null);
      }
      await this.folders.finish(
        folder.id,
        await this.drafts(folder.partNumber, facts, folder.drafts),
      );
      this.problem = null;
    } catch (err) {
      const message = (err as Error).message;
      const billing = err instanceof AnthropicBillingError;
      if (billing) {
        this.pausedUntil = Date.now() + PAUSE_MS;
        this.problem = 'The Claude API key has no credit left, so photos are not read.';
      }
      this.logger.warn(`${folder.name}: ${message}`);
      await this.folders.failed(folder.id, message, !billing);
    }
  }

  async photo(id: string, key: string, size: number): Promise<PhotoImage | null> {
    try {
      const original = await this.storage.getShownImage(key);
      const data = await sharp(original)
        .rotate()
        .resize(size, size, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 85 })
        .toBuffer();
      const codes = await readCodes(original).catch((err: Error) => {
        this.logger.warn(`Codes of photo ${key}: ${err.message}`);
        return undefined;
      });
      return { id, data: data.toString('base64'), codes };
    } catch (err) {
      this.logger.warn(`Photo ${key}: ${(err as Error).message}`);
      return null;
    }
  }

  private async askPhotos(images: PhotoImage[], question: string): Promise<unknown> {
    return answerJson(
      await this.claude.create({
        max_tokens: 12_000,
        system: FACTS_PROMPT,
        jsonSchema: FACTS_SCHEMA,
        messages: [
          {
            role: 'user',
            content: [
              ...images.flatMap((image, i) => [
                { type: 'text' as const, text: `Photo ${i + 1}` },
                {
                  type: 'image' as const,
                  source: {
                    type: 'base64' as const,
                    media_type: 'image/jpeg' as const,
                    data: image.data,
                  },
                },
              ]),
              { type: 'text', text: question },
            ],
          },
        ],
      }),
    );
  }

  /** A close look at one sticker whose print and QR code seem to differ. */
  private async readLabel(label: string): Promise<string | null> {
    const answer = answerJson(
      await this.claude.create({
        max_tokens: 2_000,
        system: LABEL_PROMPT,
        jsonSchema: LABEL_SCHEMA,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: label } },
              { type: 'text', text: 'Which SKU is printed on the sticker?' },
            ],
          },
        ],
      }),
    ) as { sku?: string | null };
    return answer?.sku ?? null;
  }

  /**
   * One row per item. An item on record keeps its row, unless its number was
   * never looked up, and items with the same number share one eBay search, also
   * one of the last days. Null when today's searches ran out on the way.
   */
  private async drafts(
    folderNumber: string,
    facts: PhotoFacts[],
    before: SheetDraft[],
  ): Promise<SheetDraft[] | null> {
    const searches = new Map<string, ReturnType<PhotoListingsService['lookUp']>>();
    for (const { item, market, specifics, marketAt } of before) {
      const age = marketAt ? Date.now() - Date.parse(marketAt) : Infinity;
      if (item.partNumber && age < MARKET_DAYS * 86_400_000) {
        searches.set(item.partNumber, Promise.resolve({ listings: market, specifics: specifics ?? {}, asked: true }));
      }
    }
    const rows: SheetDraft[] = [];
    for (const fact of facts) {
      const kept = draftOf(fact, before);
      if (kept?.marketAt) {
        rows.push(kept);
        continue;
      }
      const { partNumber, note } = rowPartNumber(folderNumber, fact);
      if (partNumber && !searches.has(partNumber)) {
        searches.set(partNumber, this.listings.lookUp(partNumber));
      }
      const found = await searches.get(partNumber);
      if (found && !found.asked) {
        if (!(await this.listings.canSearch())) return null;
        // Tried again later: a row without a price would say that eBay has none.
        throw new Error(`eBay did not answer about ${partNumber}`);
      }
      rows.push(
        await this.draft(fact, partNumber, note, found?.listings ?? [], found?.specifics ?? {}),
      );
    }
    return rows;
  }

  private async draft(
    facts: PhotoFacts,
    partNumber: string,
    note: string | null,
    market: MarketListing[],
    specifics: Record<string, string>,
  ): Promise<SheetDraft> {
    const numbers = [partNumber, facts.stickerNumber, facts.markedNumber].filter(
      (n): n is string => Boolean(n),
    );
    const settled = await this.listings.vehiclesFor(numbers, market);
    const makes = [...new Set([facts.brand, settled.vehicles[0]?.make].flatMap((m) => sisterMakes(m)))];
    const models = makes.length ? await this.listings.modelYears(makes) : {};
    const answer = answerJson(
      await this.claude.create({
        max_tokens: 6_000,
        system: DRAFT_PROMPT,
        jsonSchema: DRAFT_SCHEMA,
        messages: [
          {
            role: 'user',
            content: JSON.stringify({
              partNumber,
              photos: { ...facts, photoIds: undefined, sku: undefined, skuOptions: undefined },
              listings: market.map(({ seller: _seller, ...listing }) => listing),
              specifics,
              vehicles: settled.vehicles,
              models,
            }),
          },
        ],
      }),
    );
    const { item, vehicles } = draftItem(facts, partNumber, answer);
    const checks = [...(note ? [note] : []), ...item.problems];

    // Settled ones first, then what a listing of this number really names.
    const { vehicles: named, whole } = withoutWholeModels(
      vehicles.filter((v) => listingNames(v, market, numbers)),
      models,
      settled.vehicles,
    );
    if (whole.length) checks.push('The listings give no years: check the years in Fits Vehicles');
    let checked = await this.listings.checkVehicles(addVehicles(settled.vehicles, named));
    if (!checked.known) {
      const coded = await this.listings.vehiclesFor(numbers, market, true);
      checked = coded.known ? coded : await this.listings.checkVehicles(vehicles);
      if (checked.known) checks.push('Vehicles come from the number system only: check them');
    }
    item.vehicles = checked.vehicles.slice(0, checked.known);
    if (!item.vehicles.length) checks.push('No vehicle found: add Fits Vehicles');

    const chosen = ebayPrice(market, item);
    const category =
      marketCategory(item, market) ?? votedCategory(market) ?? (await this.suggested(item.partName));
    if (!item.sku) checks.push(NO_STICKER);
    if (item.confidence === 'low') checks.push('Not sure what the part is');
    if (!item.brand) checks.push('Brand not known');
    return {
      item,
      title: composeTitle(item),
      price: chosen?.price ?? null,
      priceBasis: chosen?.basis ?? '',
      priceRange: priceRange(market, numbers),
      categoryId: category?.categoryId ?? null,
      categoryName: category?.categoryName ?? null,
      checks: [...new Set(checks)],
      market,
      specifics,
      marketAt: new Date().toISOString(),
    };
  }

  /** eBay's own suggestion for the part name, when no listing helps. */
  async suggested(
    partName: string | null,
  ): Promise<{ categoryId: string; categoryName: string } | null> {
    if (!partName) return null;
    const [first] = await this.taxonomy
      .getCategorySuggestions(partName, MOTORS_TREE)
      .catch((err: Error) => {
        this.logger.warn(`No category for ${partName}: ${err.message}`);
        return [];
      });
    return first
      ? { categoryId: first.category.categoryId, categoryName: first.category.categoryName }
      : null;
  }

  /** Puts the folders of a sheet first in line. */
  async prepare(filter: SheetFilter) {
    if (this.enabled) {
      await this.folders.want(filter);
      this.pump();
    }
    return this.progress(filter);
  }

  async progress(filter: SheetFilter) {
    const counts = await this.folders.progress(filter);
    const searching = await this.listings.canSearch();
    // Without eBay searches left, those rows are as full as they get today.
    const waiting = this.enabled ? counts.toRead + (searching ? counts.toLookUp : 0) : 0;
    return {
      ...counts,
      waiting,
      searching,
      minutes: Math.ceil((waiting * this.pace) / this.parallel / 60),
      cost: Math.round(waiting * COST_PER_FOLDER * 100) / 100,
      problem: this.enabled ? this.problem : 'Photo reading is switched off on the server.',
    };
  }
}

/** The studio's day (Pakistan, UTC+5) that is ending or has just ended. */
export function studioDay(now: Date): { day: string; from: string; to: string } {
  const day = new Date(now.getTime() + (5 - 6) * 3_600_000).toISOString().slice(0, 10);
  const from = new Date(`${day}T00:00:00+05:00`);
  return { day, from: from.toISOString(), to: new Date(from.getTime() + 86_400_000).toISOString() };
}

/** Models already there keep their years unless the new entry has more of them. */
export function addVehicles(base: PhotoVehicle[], more: PhotoVehicle[]): PhotoVehicle[] {
  const key = (v: PhotoVehicle) => `${v.make}|${v.model}`.toLowerCase().replace(/[^a-z0-9|]/g, '');
  const all = new Map(base.map((v) => [key(v), v]));
  for (const { make, model, yearFrom, yearTo } of more) {
    const vehicle = { make, model, yearFrom, yearTo };
    if (!all.has(key(vehicle))) all.set(key(vehicle), vehicle);
  }
  return [...all.values()];
}
