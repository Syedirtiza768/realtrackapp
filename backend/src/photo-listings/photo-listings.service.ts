import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import type Redis from 'ioredis';
import { DataSource, type EntityManager } from 'typeorm';
import { CatalogProduct } from '../catalog-import/entities/catalog-product.entity.js';
import { EbayBrowseApiService } from '../channels/ebay/ebay-browse-api.service.js';
import { normalizeBrand } from '../common/openai/listing-guards.js';
import { APP_REDIS } from '../common/redis/app-redis.constants.js';
import { EbayMvlService } from '../fitment/ebay-mvl.service.js';
import { EnterpriseListingIntelligenceService } from '../ingestion/enterprise-listing-intelligence.service.js';
import {
  ListingOrigin,
  ListingRecord,
} from '../listings/listing-record.entity.js';
import { PimService } from '../pim/pim.service.js';
import {
  IMAGE_DRIVE_FILE_ADDED,
  type ImageDriveFileAdded,
} from '../storage/image-drive.service.js';
import { StorageService } from '../storage/storage.service.js';
import type { HeartbeatDto, ResolveDto } from './dto/photo-listings.dto.js';
import {
  anySamePart,
  blockingReasons,
  buildDescriptionHtml,
  choosePrice,
  cleanSku,
  composeTitle,
  fitmentRows,
  marketCategory,
  listedModels,
  partKey,
  readinessGaps,
  samePart,
  shippingProfileFor,
  titleNames,
  vehiclesFromTitles,
  votedCategory,
  type MarketListing,
  type PhotoItem,
  type PhotoVehicle,
} from './photo-listings.rules.js';

/** A folder waits this long after its last photo. */
const SETTLE_MINUTES = 5;
const CLAIM_MINUTES = 45;
const MAX_ATTEMPTS = 3;
/** eBay searches a day this feature may use, out of 5,000 shared by the app. */
const MARKET_SEARCHES_PER_DAY = 3500;
/** Left for the folders already being worked on when the queue pauses. */
const MARKET_SEARCHES_IN_HAND = 20;
const HEARTBEAT_KEY = 'photo-listings:worker';
const PIM_SYNC_DELAY_MS = 20_000;
const SOURCE = 'photo-listings';
const PAGE_SIZE = 50;
const MARKET = 'US';

const CONDITIONS = {
  used: ['3000', 'Used'],
  new: ['1500', 'New other (see details)'],
  for_parts: ['7000', 'For parts or not working'],
} as const;

type Outcome = 'created' | 'existing' | 'review' | 'dismissed';

interface JobRow {
  id: string;
  folder_id: string;
  claim_token: string;
  name: string;
  linked_part_number: string | null;
  notes: string | null;
}

interface ExistingRow {
  sku: string;
  product_id: string | null;
  listing_id: string | null;
  title: string;
  brand: string | null;
  mpn: string | null;
  oem: string | null;
  listing_title: string | null;
  listing_mpn: string | null;
  images: string[] | null;
  source_file: string | null;
  published: boolean;
}

interface Stored {
  item: PhotoItem;
  market: MarketListing[];
}

@Injectable()
export class PhotoListingsService {
  private readonly logger = new Logger(PhotoListingsService.name);
  private readonly pimPending = new Set<string>();
  private pimTimer: NodeJS.Timeout | null = null;
  private teamId: string | null | undefined;
  private vehicleModels: Promise<Map<string, string[]>> | null = null;

  constructor(
    private readonly db: DataSource,
    @Inject(APP_REDIS) private readonly redis: Redis,
    private readonly storage: StorageService,
    private readonly browse: EbayBrowseApiService,
    private readonly mvl: EbayMvlService,
    private readonly categories: EnterpriseListingIntelligenceService,
    private readonly pim: PimService,
  ) {}

  // ─── Queue ───────────────────────────────────────────────────

  /**
   * A new photo from Google Drive queues its folder. A folder being worked on
   * goes back in the queue too, and the worker's stale claim is refused.
   * Folders filled any other way are put on hold (owner, 2026-12-21: only the
   * Google Drive ones for now); the page's "Add older folders" releases them.
   */
  @OnEvent(IMAGE_DRIVE_FILE_ADDED)
  async onFileAdded(event: ImageDriveFileAdded): Promise<void> {
    try {
      await this.db.query(
        `INSERT INTO photo_listing_jobs (folder_id, status, added_at, ready_at)
         VALUES ($1, CASE WHEN $3::timestamptz IS NULL THEN 'held' ELSE 'queued' END,
                 coalesce($3::timestamptz, now()), now() + make_interval(mins => $2))
         ON CONFLICT (folder_id) DO UPDATE SET
           added_at = greatest(photo_listing_jobs.added_at, EXCLUDED.added_at),
           status = CASE WHEN photo_listing_jobs.status IN ('queued', 'claimed')
                         THEN 'queued' ELSE EXCLUDED.status END,
           attempts = 0, claim_token = NULL,
           error = NULL, ready_at = EXCLUDED.ready_at, updated_at = now()`,
        [event.folderId, SETTLE_MINUTES, event.addedAt ?? null],
      );
    } catch (err) {
      // Never fail an upload over this; "Add existing folders" catches it up.
      this.logger.error(
        `Could not queue folder ${event.folderId}: ${(err as Error).message}`,
      );
    }
  }

  /** Queue the folders on hold and every part folder never looked at. */
  async queueExisting(): Promise<{ queued: number }> {
    const rows = await this.db.query<unknown[]>(
      `INSERT INTO photo_listing_jobs (folder_id, added_at)
       SELECT id, created_at FROM image_drive_folders
        WHERE file_count > 0 AND name ~ '[0-9]'
       ON CONFLICT (folder_id) DO NOTHING RETURNING id`,
    );
    const [, released] = await this.db.query<[unknown[], number]>(
      `UPDATE photo_listing_jobs SET status = 'queued', updated_at = now() WHERE status = 'held'`,
    );
    return { queued: rows.length + released };
  }

  async heartbeat(dto: HeartbeatDto): Promise<void> {
    await this.redis.set(
      HEARTBEAT_KEY,
      JSON.stringify({ ...dto, at: new Date().toISOString() }),
    );
  }

  async claim(limit: number) {
    await this.db.query(
      `UPDATE photo_listing_jobs
          SET status = 'failed', claim_token = NULL, updated_at = now(),
              error = coalesce(error, 'The PC stopped while working on this folder')
        WHERE status = 'claimed' AND attempts >= $1
          AND claimed_at < now() - make_interval(mins => $2)`,
      [MAX_ATTEMPTS, CLAIM_MINUTES],
    );
    // Without eBay's prices and categories the listings would be guesses, so
    // the queue waits for the next day's searches instead.
    const searches = Number(await this.redis.get(this.marketDayKey())) || 0;
    if (searches >= MARKET_SEARCHES_PER_DAY - MARKET_SEARCHES_IN_HAND) {
      return { jobs: [] };
    }
    // TypeORM returns [rows, count] for UPDATE … RETURNING.
    const [claimed] = await this.db.query<
      [Array<{ id: string; claim_token: string; folder_id: string }>, number]
    >(
      `UPDATE photo_listing_jobs j
          SET status = 'claimed', claimed_at = now(), claim_token = gen_random_uuid(),
              attempts = attempts + 1, updated_at = now()
        WHERE j.id IN (
          SELECT id FROM photo_listing_jobs
           WHERE (status = 'queued' AND ready_at <= now())
              OR (status = 'claimed' AND claimed_at < now() - make_interval(mins => $2))
           ORDER BY added_at DESC
           LIMIT $1 FOR UPDATE SKIP LOCKED)
        RETURNING j.id, j.claim_token, j.folder_id`,
      [limit, CLAIM_MINUTES],
    );
    if (!claimed.length) return { jobs: [] };
    const folderIds = claimed.map((job) => job.folder_id);
    const folders = await this.db.query<
      Array<{
        id: string;
        name: string;
        linked: string | null;
        notes: string | null;
      }>
    >(
      `SELECT id, name, linked_part_number AS linked, notes
         FROM image_drive_folders WHERE id = ANY($1)`,
      [folderIds],
    );
    const photos = await this.db.query<
      Array<{ id: string; folder_id: string; filename: string; s3_key: string }>
    >(
      `SELECT id, folder_id, filename, s3_key FROM image_drive_assets
        WHERE folder_id = ANY($1) AND deleted_at IS NULL ORDER BY created_at, filename`,
      [folderIds],
    );
    const earlier = await this.db.query<Array<{ job_id: string; sku: string }>>(
      `SELECT job_id, sku FROM photo_listing_items
        WHERE job_id = ANY($1) AND outcome IN ('created', 'existing') AND sku IS NOT NULL`,
      [claimed.map((job) => job.id)],
    );
    return {
      jobs: claimed.map((job) => {
        const folder = folders.find((f) => f.id === job.folder_id);
        return {
          id: job.id,
          claimToken: job.claim_token,
          folderName: folder?.name ?? '',
          partNumber: folder?.linked ?? folder?.name ?? '',
          notes: folder?.notes ?? null,
          knownSkus: earlier
            .filter((e) => e.job_id === job.id)
            .map((e) => e.sku),
          photos: photos
            .filter((p) => p.folder_id === job.folder_id)
            .map((p) => ({
              id: p.id,
              filename: p.filename,
              path: `/api/storage/serve/${p.s3_key.split('/').map(encodeURIComponent).join('/')}`,
            })),
        };
      }),
    };
  }

  private async claimedJob(id: string, token: string): Promise<JobRow> {
    const [job] = await this.db.query<JobRow[]>(
      `SELECT j.id, j.folder_id, j.claim_token, f.name, f.linked_part_number, f.notes
         FROM photo_listing_jobs j JOIN image_drive_folders f ON f.id = j.folder_id
        WHERE j.id = $1 AND j.status = 'claimed' AND j.claim_token = $2`,
      [id, token],
    );
    if (!job) {
      throw new ConflictException('This folder changed or was taken over');
    }
    return job;
  }

  async fail(id: string, token: string, error: string, release: boolean) {
    await this.claimedJob(id, token);
    await this.db.query(
      `UPDATE photo_listing_jobs SET claim_token = NULL, error = $2, updated_at = now(),
              attempts = attempts - $3::int,
              status = CASE WHEN $3::int = 0 AND attempts >= $4 THEN 'failed' ELSE 'queued' END,
              ready_at = CASE WHEN $3::int = 1 THEN ready_at ELSE now() + interval '30 minutes' END
        WHERE id = $1`,
      [id, error, release ? 1 : 0, MAX_ATTEMPTS],
    );
  }

  // ─── What we already know ────────────────────────────────────

  private existing(skus: string[]): Promise<ExistingRow[]> {
    if (!skus.length) return Promise.resolve([]);
    return this.db.query<ExistingRow[]>(
      `SELECT k.sku, p.id AS product_id, l.id AS listing_id,
              coalesce(p.title, l.title) AS title, coalesce(p.brand, l."cBrand") AS brand,
              p.mpn, p.oem_part_number AS oem, l.title AS listing_title,
              l."cManufacturerPartNumber" AS listing_mpn, p.image_urls AS images,
              p.source_file,
              (coalesce(l.status = 'published' OR l."ebayListingId" IS NOT NULL, false)
               OR EXISTS (SELECT 1 FROM ebay_published_listings e
                           WHERE e.sku = k.sku AND e.listing_status = 'ACTIVE')) AS published
         FROM unnest($1::text[]) AS k(sku)
         LEFT JOIN catalog_products p ON p.sku = k.sku
         LEFT JOIN LATERAL (
           SELECT * FROM listing_records r
            WHERE r."customLabelSku" = k.sku AND r."deletedAt" IS NULL
            ORDER BY (r.marketplace = 'US') DESC LIMIT 1) l ON true
        WHERE p.id IS NOT NULL OR l.id IS NOT NULL`,
      [skus],
    );
  }

  /**
   * Part numbers of the row and whether they are this part. The catalogue
   * product and the listing row can disagree with each other; that is a
   * conflict as well.
   */
  private matches(row: ExistingRow, numbers: Array<string | null>): boolean {
    const product = [row.mpn, row.oem].filter(Boolean);
    const listing = [row.listing_mpn].filter(Boolean);
    return (
      titleNames(row.title, numbers) ||
      ((!product.length || anySamePart(product, numbers)) &&
        (!listing.length || anySamePart(listing, numbers)) &&
        product.length + listing.length > 0)
    );
  }

  async lookup(
    id: string,
    token: string,
    input: { skus: string[]; partNumbers: string[]; market?: boolean },
  ) {
    const job = await this.claimedJob(id, token);
    const skus = input.skus
      .map(cleanSku)
      .filter((s): s is string => Boolean(s));
    const numbers = [
      job.linked_part_number ?? job.name,
      ...input.partNumbers,
    ].filter((n) => partKey(n).length >= 4);
    const rows = await this.existing(skus);
    const keys = [
      ...new Set(numbers.map((n) => n.toLowerCase().replace(/[^a-z0-9]/g, ''))),
    ];
    const [{ listed }] = await this.db.query<Array<{ listed: boolean }>>(
      `SELECT EXISTS (SELECT 1 FROM catalog_products WHERE mpn_normalized = ANY($1)) AS listed`,
      [[...new Set([...keys, ...numbers.map(partKey)])]],
    );
    const market = input.market ? await this.market(id, numbers[0]) : [];
    const siblings = input.market
      ? await this.db.query<Array<Record<string, unknown>>>(
          `SELECT sku, title, brand, mpn, part_type AS "partType", category_id AS "categoryId",
                  category_name AS "categoryName", price::float AS price
             FROM catalog_products
            WHERE coalesce(vertical, 'automotive') = 'automotive'
              AND mpn_normalized = ANY($1) AND NOT (sku = ANY($2))
            ORDER BY "createdAt" DESC LIMIT 5`,
          [keys, skus],
        )
      : [];
    return {
      existing: rows.map((row) => ({
        sku: row.sku,
        title: row.title,
        samePart: this.matches(row, numbers),
      })),
      /** False: no item with this number exists, so its sticker cannot be a known one. */
      numberListed: listed,
      siblings,
      market,
      vehicles: input.market
        ? (await this.vehiclesFor(numbers, market)).vehicles
        : [],
    };
  }

  /**
   * The vehicles of a number without asking Claude: what other sellers and our
   * own titles agree on, as rows of eBay's vehicle list.
   */
  private async vehiclesFor(
    numbers: Array<string | null>,
    market: MarketListing[],
  ) {
    const own = await this.db.query<Array<{ title: string }>>(
      `SELECT title FROM catalog_products
        WHERE coalesce(vertical, 'automotive') = 'automotive' AND mpn_normalized = ANY($1)
        ORDER BY "createdAt" DESC LIMIT 10`,
      [[...new Set(numbers.map(partKey).filter((key) => key.length >= 7))]],
    );
    return this.checkVehicles(
      vehiclesFromTitles(
        // All of ours are one voice: vehicles were often copied between them.
        [...market, ...own.map((o) => ({ title: o.title, seller: ' us' }))],
        numbers,
        await this.models(),
      ),
    ).then((checked) => ({
      ...checked,
      vehicles: checked.vehicles.slice(0, checked.known),
    }));
  }

  /** Makes and models of eBay's US vehicle list; it changes a few times a year. */
  private models(): Promise<Map<string, string[]>> {
    this.vehicleModels ??= this.db
      .query<Array<{ make: string; models: string[] }>>(
        `SELECT make, array_agg(DISTINCT model) AS models FROM ebay_mvl_entries
          WHERE marketplace = 'US' AND year >= 1985 GROUP BY make`,
      )
      .then((rows) => new Map(rows.map((r) => [r.make, r.models])))
      .catch((err: Error) => {
        this.vehicleModels = null;
        throw err;
      });
    return this.vehicleModels;
  }

  /** Other sellers' eBay listings for the number, kept for the price step. */
  private async market(
    jobId: string,
    partNumber: string | undefined,
  ): Promise<MarketListing[]> {
    if (!partNumber) return [];
    const listings = await this.searchEbay(partNumber);
    await this.redis.set(
      `photo-listings:market:job:${jobId}`,
      JSON.stringify(listings),
      'EX',
      86_400,
    );
    return listings;
  }

  /** eBay's daily allowance starts at 08:00 UTC. */
  private marketDayKey(): string {
    const start = new Date(Date.now() - 8 * 3_600_000);
    return `photo-listings:market:${start.toISOString().slice(0, 10)}`;
  }

  /** Up to 25 used and new parts by other sellers; empty when eBay is not to be asked. */
  private async searchEbay(query: string): Promise<MarketListing[]> {
    const day = this.marketDayKey();
    const used = await this.redis.incr(day);
    if (used === 1) await this.redis.expire(day, 172_800);
    if (used > MARKET_SEARCHES_PER_DAY) return [];
    try {
      const result = await this.browse.search({
        q: query,
        categoryIds: '6028',
        limit: 40,
        marketplaceId: 'EBAY_US',
        retryOnRateLimit: false,
      });
      const items = result.itemSummaries ?? [];
      const legacy = (itemId: string) => itemId.split('|')[1] ?? itemId;
      const own = await this.db.query<Array<{ id: string }>>(
        `SELECT DISTINCT ebay_item_id AS id FROM ebay_published_listings WHERE ebay_item_id = ANY($1)`,
        [items.map((i) => legacy(i.itemId))],
      );
      const ownIds = new Set(own.map((o) => o.id));
      return items
        .filter(
          (i) => !ownIds.has(legacy(i.itemId)) && i.price?.currency === 'USD',
        )
        .slice(0, 25)
        .map((i) => ({
          id: legacy(i.itemId),
          title: i.title,
          price: Number(i.price.value) || 0,
          condition: i.condition ?? '',
          seller: i.seller?.username ?? '',
          categoryId: i.categories?.[0]?.categoryId ?? null,
          categoryName: i.categories?.[0]?.categoryName ?? null,
        }));
    } catch (err) {
      this.logger.warn(
        `eBay search for ${query} failed: ${(err as Error).message}`,
      );
      return [];
    }
  }

  // ─── Results ─────────────────────────────────────────────────

  async saveResult(id: string, token: string, items: PhotoItem[]) {
    const job = await this.claimedJob(id, token);
    const raw = await this.redis.get(`photo-listings:market:job:${id}`);
    const market = raw ? (JSON.parse(raw) as MarketListing[]) : [];
    // A second look at a folder replaces what the first one left open.
    await this.db.query(
      `DELETE FROM photo_listing_items WHERE job_id = $1 AND outcome IN ('review', 'existing')`,
      [id],
    );
    const outcomes: Array<{
      sku: string | null;
      outcome: Outcome;
      reasons: string[];
    }> = [];
    const seen = new Set<string>();
    for (const item of items) {
      const sku = cleanSku(item.sku);
      if (sku && seen.has(sku)) continue;
      if (sku) seen.add(sku);
      const result = await this.decide(job, { item: { ...item, sku }, market });
      await this.record(id, { item: { ...item, sku }, market }, result);
      outcomes.push({ sku, outcome: result.outcome, reasons: result.reasons });
    }
    if (!items.length) {
      await this.record(
        id,
        { item: emptyItem(job.linked_part_number ?? job.name), market },
        { outcome: 'review', reasons: ['No part found in the photos'] },
      );
    }
    await this.db.query(
      `UPDATE photo_listing_jobs SET status = 'done', claim_token = NULL, error = NULL, updated_at = now()
        WHERE id = $1 AND claim_token = $2`,
      [id, token],
    );
    return { outcomes };
  }

  private async decide(
    job: Pick<JobRow, 'folder_id' | 'name' | 'linked_part_number'>,
    { item, market }: Stored,
  ): Promise<{
    outcome: Outcome;
    reasons: string[];
    title?: string;
    productId?: string;
    listingId?: string;
  }> {
    const folderNumber = job.linked_part_number ?? job.name;
    const numbers = [item.partNumber, folderNumber, ...item.otherPartNumbers];

    if (item.sku) {
      const [row] = await this.existing([item.sku]);
      if (row) {
        if (!this.matches(row, numbers)) {
          return {
            outcome: 'review',
            reasons: [
              `${item.sku} already belongs to another part: "${row.title}" (${row.mpn ?? row.listing_mpn ?? 'no number'}). Nothing was changed.`,
            ],
            productId: row.product_id ?? undefined,
            listingId: row.listing_id ?? undefined,
          };
        }
        const added = await this.addPhotos(job.folder_id, item, row);
        return {
          outcome: 'existing',
          reasons: added ? [`${added} photos added`] : [],
          title: row.title,
          productId: row.product_id ?? undefined,
          listingId: row.listing_id ?? undefined,
        };
      }
    }

    const reasons = blockingReasons(item);
    if (
      item.partNumber &&
      !numbers.slice(1).some((n) => samePart(n, item.partNumber))
    ) {
      reasons.push(
        `The part shows ${item.partNumber}, but the folder is named ${folderNumber}`,
      );
    }
    if (reasons.length) return { outcome: 'review', reasons };
    return this.create(job.folder_id, item, market);
  }

  /** Photos for a listing that has none, or that this feature made. */
  private async addPhotos(
    folderId: string,
    item: PhotoItem,
    row: ExistingRow,
  ): Promise<number> {
    const current = row.images ?? [];
    if (row.published || !row.product_id) return 0;
    if (current.length && row.source_file !== SOURCE) return 0;
    const urls = await this.photoUrls(folderId, item.photoIds);
    const next = [
      ...current,
      ...urls.filter((u) => !current.includes(u)),
    ].slice(0, 24);
    if (next.length === current.length) return 0;
    await this.db.transaction(async (m) => {
      await m.query(
        `UPDATE catalog_products SET image_urls = $2, "updatedAt" = now() WHERE id = $1`,
        [row.product_id, next],
      );
      if (row.listing_id) {
        await m.query(
          `UPDATE listing_records SET "itemPhotoUrl" = $2, "updatedAt" = now() WHERE id = $1`,
          [row.listing_id, next.join('|')],
        );
      }
    });
    this.syncPimSoon(row.product_id);
    return next.length - current.length;
  }

  /** URLs of this folder's photos in the given order; unknown ids are dropped. */
  private async photoUrls(folderId: string, ids: string[]): Promise<string[]> {
    const rows = await this.db.query<Array<{ id: string; s3_key: string }>>(
      `SELECT id, s3_key FROM image_drive_assets
        WHERE folder_id = $1 AND id = ANY($2) AND deleted_at IS NULL`,
      [folderId, ids],
    );
    const byId = new Map(rows.map((r) => [r.id, r.s3_key]));
    return [...new Set(ids)]
      .map((photoId) => byId.get(photoId))
      .filter((key): key is string => Boolean(key))
      .slice(0, 24)
      .map((key) => this.storage.getCdnUrl(key));
  }

  private async studioTeam(): Promise<string | null> {
    if (this.teamId === undefined) {
      const [team] = await this.db.query<Array<{ id: string }>>(
        `SELECT id FROM teams WHERE name = 'Team Studio' LIMIT 1`,
      );
      this.teamId = team?.id ?? null;
    }
    return this.teamId;
  }

  private async create(
    folderId: string,
    input: PhotoItem,
    market: MarketListing[],
  ) {
    // eBay's vehicle list first; Claude's research when it settles nothing.
    let checked = await this.vehiclesFor([input.partNumber], market);
    const vehicleBasis = checked.known ? 'vehicle list' : 'Claude';
    if (!checked.known) {
      checked = await this.checkVehicles(
        input.vehicles.filter((v) => v.yearTo >= v.yearFrom),
      );
    }
    const item: PhotoItem = {
      ...input,
      brand: normalizeBrand(input.brand!.trim()),
      // The title names the first one: one eBay knows, with the years it knows.
      vehicles: checked.vehicles,
    };
    const fitment = checked.accepted;
    const sku = item.sku!;
    const title = composeTitle(item);
    const urls = await this.photoUrls(folderId, item.photoIds);
    const [conditionId, conditionLabel] = CONDITIONS[item.condition];
    const { price, basis: priceBasis } = choosePrice(
      market,
      item.comparableIds,
      item.partNumber,
    );

    const category = await this.categoryFor(sku, title, item, market);

    const gaps = readinessGaps({
      title,
      photoCount: urls.length,
      categoryId: category.categoryId,
      descriptionText: item.description ?? '',
      problems: item.problems,
    });
    if (category.categoryId && !category.sure) {
      gaps.push(`Check the eBay category (${category.categoryName})`);
    }
    if (item.vehicles.length && !fitment.length) {
      gaps.push(
        checked.unavailable
          ? 'The vehicles could not be checked against eBay’s vehicle list'
          : 'None of the vehicles is in eBay’s vehicle list',
      );
    }
    const ready = gaps.length === 0;
    const description = buildDescriptionHtml(item);
    const oem = [item.partNumber, ...item.otherPartNumbers]
      .filter(Boolean)
      .join(', ');
    const teamId = await this.studioTeam();
    const shippingProfile = shippingProfileFor(item.packedWeightKg);
    const [{ row: sourceRow }] = await this.db.query<Array<{ row: number }>>(
      `SELECT nextval('photo_listing_row_seq')::int AS row`,
    );
    const common = {
      title,
      description,
      categoryId: category.categoryId,
      categoryName: category.categoryName,
      conditionId,
      conditionLabel,
      location: 'Dubai, AE',
      format: 'FixedPrice',
      duration: 'GTC',
      weight: item.packedWeightKg,
      teamId,
    };

    const save = async (m: EntityManager) => {
      const product = await m.getRepository(CatalogProduct).save(
        m.getRepository(CatalogProduct).create({
          ...common,
          sku,
          mpn: item.partNumber,
          mpnNormalized: item.partNumber!.toLowerCase().replace(/[\s-]/g, ''),
          titleNormalized: title.toLowerCase(),
          brand: item.brand,
          brandNormalized: item.brand!.toLowerCase(),
          partType: item.partName,
          placement: item.position,
          material: item.material,
          features: item.features.join(', ') || null,
          countryOfOrigin: item.countryOfOrigin,
          oemPartNumber: oem,
          price,
          quantity: 1,
          imageUrls: urls,
          shippingProfile,
          returnProfile: 'BL Auto Return policy 1',
          paymentProfile: 'BL Auto Payment Policy 1',
          sourceFile: SOURCE,
          sourceRow,
          fitmentData: fitment.length ? fitment : null,
          fitmentRows: fitment.length ? fitment : null,
          fitmentStatus: fitment.length ? 'validated' : 'pending',
          donorMake: item.vehicles[0]?.make ?? null,
          donorModel: item.vehicles[0]?.model ?? null,
          optimizationStatus: 'not_applicable_trusted_import',
          optimizationVersion: 1,
          optimizedAt: new Date(),
          optimizationWarnings: gaps.map((message) => ({ message })),
          manualReview: !ready,
          verticalAttributes: {
            _photoPriceBasis: priceBasis,
            _photoVehicleBasis: vehicleBasis,
          },
        } as Partial<CatalogProduct>),
      );
      const listing = await m.getRepository(ListingRecord).save(
        m.getRepository(ListingRecord).create({
          ...common,
          sourceFileName: SOURCE,
          sourceFilePath: SOURCE,
          sheetName: 'Image Drive',
          sourceRowNumber: sourceRow,
          origin: ListingOrigin.PIPELINE_IMPORT,
          action: 'Add',
          customLabelSku: sku,
          startPrice: price.toFixed(2),
          startPriceNum: price,
          quantity: '1',
          quantityNum: 1,
          itemPhotoUrl: urls.join('|'),
          shippingProfileName: shippingProfile,
          returnProfileName: 'BL Auto Return policy 1',
          paymentProfileName: 'BL Auto Payment Policy 1',
          cBrand: item.brand,
          cType: item.partName,
          cPlacement: item.position,
          cMaterial: item.material,
          cFeatures: item.features.join(', ') || null,
          cManufacturerPartNumber: item.partNumber,
          cOeOemPartNumber: oem,
          countryOfOrigin: item.countryOfOrigin,
          extractedMake: item.vehicles[0]?.make ?? null,
          extractedModel: item.vehicles[0]?.model ?? null,
          marketplace: MARKET,
          status: ready ? 'ready' : 'draft',
          // Keeps the server's own AI enrichment off a finished listing.
          enrichmentStage: 'completed',
        } as Partial<ListingRecord>),
      );
      return { productId: product.id, listingId: listing.id };
    };

    try {
      const ids = await this.db.transaction(save);
      this.syncPimSoon(ids.productId);
      return { outcome: 'created' as const, reasons: gaps, title, ...ids };
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        return {
          outcome: 'review' as const,
          reasons: [
            `${sku} was added by someone else at the same moment. Retry this folder.`,
          ],
          title,
        };
      }
      throw err;
    }
  }

  /**
   * Rows eBay's vehicle list knows, and the vehicles with the ones it knows
   * first, cut to the years it knows.
   */
  private async checkVehicles(vehicles: PhotoVehicle[]): Promise<{
    accepted: Record<string, unknown>[];
    vehicles: PhotoVehicle[];
    /** How many of the vehicles, from the first, the list knows. */
    known: number;
    unavailable: boolean;
  }> {
    const accepted: Record<string, unknown>[] = [];
    const known: PhotoVehicle[] = [];
    const unknown: PhotoVehicle[] = [];
    let unavailable = false;
    for (const vehicle of vehicles) {
      const rows: Record<string, unknown>[] = [];
      for (const names of listedModels(vehicle)) {
        const result = await this.mvl
          .validateFitmentData(
            fitmentRows(names.map((model) => ({ ...vehicle, model }))),
            EbayMvlService.MOTORS_PARTS_CATEGORY,
            { keepNeedsReview: false },
          )
          .catch(() => null);
        unavailable ||= !result || result.apiUnavailable;
        rows.push(...(result?.accepted ?? []));
        if (rows.length) break;
      }
      const years = rows.map((row) => Number(row.Year)).filter(Boolean);
      if (years.length) {
        accepted.push(...rows);
        known.push({
          ...vehicle,
          yearFrom: Math.min(...years),
          yearTo: Math.max(...years),
        });
      } else {
        unknown.push(vehicle);
      }
    }
    return {
      accepted,
      vehicles: [...known, ...unknown],
      known: known.length,
      unavailable,
    };
  }

  /**
   * The category other sellers use for the same part, else for parts of the
   * same name. Live listings always sit in a leaf category, so neither needs a
   * further check. The app's keyword map is the last resort and a person has to
   * look at it: it put an airbag sensor under "Voltage Regulators".
   */
  private async categoryFor(
    sku: string,
    title: string,
    item: PhotoItem,
    market: MarketListing[],
  ): Promise<{
    categoryId: string | null;
    categoryName: string | null;
    sure: boolean;
  }> {
    const known =
      marketCategory(item, market) ??
      votedCategory(await this.searchEbay(`${item.brand} ${item.partName}`));
    if (known) return { ...known, sure: true };
    const guess = await this.categories.resolvePublishableCategory({
      sku,
      title,
      brand: item.brand,
      partType: item.partName,
      placement: item.position,
    } as CatalogProduct);
    return { ...guess, sure: false };
  }

  private async record(
    jobId: string,
    stored: Stored,
    result: {
      outcome: Outcome;
      reasons: string[];
      title?: string;
      productId?: string;
      listingId?: string;
    },
  ): Promise<void> {
    await this.db.query(
      `INSERT INTO photo_listing_items
         (job_id, sku, part_number, title, outcome, reasons, data, catalog_product_id, listing_id)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9)`,
      [
        jobId,
        stored.item.sku,
        stored.item.partNumber,
        result.title ?? (composeTitle(stored.item) || null),
        result.outcome,
        JSON.stringify(result.reasons),
        JSON.stringify(stored),
        result.productId ?? null,
        result.listingId ?? null,
      ],
    );
  }

  /** New listings show in PIM within a minute instead of after the nightly sync. */
  private syncPimSoon(productId: string): void {
    this.pimPending.add(productId);
    if (this.pimTimer) return;
    this.pimTimer = setTimeout(() => {
      this.pimTimer = null;
      const ids = [...this.pimPending];
      this.pimPending.clear();
      this.pim.syncCatalogProducts(ids).catch((err: Error) =>
        // The nightly sync picks these up.
        this.logger.warn(
          `PIM sync of ${ids.length} products failed: ${err.message}`,
        ),
      );
    }, PIM_SYNC_DELAY_MS);
    this.pimTimer.unref();
  }

  // ─── Review page ─────────────────────────────────────────────

  async summary() {
    const jobs = await this.db.query<Array<{ status: string; n: number }>>(
      `SELECT status, count(*)::int AS n FROM photo_listing_jobs GROUP BY status`,
    );
    const items = await this.db.query<Array<{ outcome: string; n: number }>>(
      `SELECT outcome, count(*)::int AS n FROM photo_listing_items GROUP BY outcome`,
    );
    const [{ n: unqueued }] = await this.db.query<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM image_drive_folders f
        WHERE f.file_count > 0 AND f.name ~ '[0-9]'
          AND NOT EXISTS (SELECT 1 FROM photo_listing_jobs j
                           WHERE j.folder_id = f.id AND j.status <> 'held')`,
    );
    const raw = await this.redis.get(HEARTBEAT_KEY);
    return {
      jobs: Object.fromEntries(jobs.map((r) => [r.status, r.n])),
      items: Object.fromEntries(items.map((r) => [r.outcome, r.n])),
      unqueued,
      worker: raw ? (JSON.parse(raw) as HeartbeatDto & { at: string }) : null,
    };
  }

  async listItems(outcome: string, page: number) {
    const rows = await this.db.query<
      Array<Record<string, unknown> & { s3: string[] | null }>
    >(
      `SELECT i.id, i.sku, i.part_number AS "partNumber", i.title, i.outcome, i.reasons,
              i.catalog_product_id AS "catalogProductId", i.updated_at AS "updatedAt",
              i.data #>> '{item,brand}' AS brand, i.data #>> '{item,partName}' AS "partName",
              f.id AS "folderId", f.name AS "folderName",
              ARRAY(SELECT coalesce(a.s3_key_thumb, a.s3_key) FROM image_drive_assets a
                     WHERE a.folder_id = f.id AND a.deleted_at IS NULL
                     ORDER BY a.created_at LIMIT 4) AS s3,
              count(*) OVER ()::int AS total
         FROM photo_listing_items i
         JOIN photo_listing_jobs j ON j.id = i.job_id
         JOIN image_drive_folders f ON f.id = j.folder_id
        WHERE i.outcome = $1
        ORDER BY i.updated_at DESC LIMIT $2 OFFSET $3`,
      [outcome, PAGE_SIZE, (page - 1) * PAGE_SIZE],
    );
    return {
      total: Number(rows[0]?.total ?? 0),
      page,
      pageSize: PAGE_SIZE,
      items: rows.map((row) => ({
        ...row,
        s3: undefined,
        total: undefined,
        thumbnails: (row.s3 ?? []).map((key) => this.storage.getCdnUrl(key)),
      })),
    };
  }

  async listFailed() {
    return this.db.query<Array<Record<string, unknown>>>(
      `SELECT j.id, f.name AS "folderName", j.error, j.updated_at AS "updatedAt"
         FROM photo_listing_jobs j JOIN image_drive_folders f ON f.id = j.folder_id
        WHERE j.status = 'failed' ORDER BY j.updated_at DESC LIMIT 100`,
    );
  }

  async retryFailed(): Promise<{ queued: number }> {
    const [, count] = await this.db.query<[unknown[], number]>(
      `UPDATE photo_listing_jobs SET status = 'queued', attempts = 0, error = NULL,
              ready_at = now(), updated_at = now() WHERE status = 'failed'`,
    );
    return { queued: count };
  }

  async resolve(itemId: string, dto: ResolveDto) {
    const [row] = await this.db.query<
      Array<{
        id: string;
        job_id: string;
        outcome: Outcome;
        data: Stored;
        folder_id: string;
        name: string;
        linked_part_number: string | null;
      }>
    >(
      `SELECT i.id, i.job_id, i.outcome, i.data, f.id AS folder_id, f.name, f.linked_part_number
         FROM photo_listing_items i JOIN photo_listing_jobs j ON j.id = i.job_id
         JOIN image_drive_folders f ON f.id = j.folder_id WHERE i.id = $1`,
      [itemId],
    );
    if (!row) throw new NotFoundException('Item not found');
    if (row.outcome !== 'review') {
      throw new ConflictException('This item is no longer waiting for review');
    }
    if (dto.action === 'dismiss') {
      await this.db.query(
        `UPDATE photo_listing_items SET outcome = 'dismissed', updated_at = now() WHERE id = $1`,
        [itemId],
      );
      return { outcome: 'dismissed' as Outcome, reasons: [] as string[] };
    }
    if (dto.action === 'retry') {
      await this.db.query(
        `UPDATE photo_listing_jobs SET status = 'queued', added_at = now(), attempts = 0,
                claim_token = NULL, error = NULL, ready_at = now(), updated_at = now() WHERE id = $1`,
        [row.job_id],
      );
      return { outcome: 'review' as Outcome, reasons: ['Queued again'] };
    }

    if (dto.sku && !cleanSku(dto.sku)) {
      throw new BadRequestException(
        'Enter the SKU as printed, for example BU1-17425',
      );
    }
    const stored = row.data;
    const number = dto.partNumber?.trim() || stored.item.partNumber;
    const item: PhotoItem = {
      ...stored.item,
      sku: cleanSku(dto.sku ?? stored.item.sku),
      partNumber: number,
      brand: dto.brand?.trim() || stored.item.brand,
      partName: dto.partName?.trim() || stored.item.partName,
      // A person has looked at it; the folder name no longer decides.
      problems: [],
      confidence:
        stored.item.confidence === 'low' ? 'medium' : stored.item.confidence,
    };
    const result = await this.decide(
      {
        folder_id: row.folder_id,
        name: number ?? row.name,
        linked_part_number: number,
      },
      { item, market: stored.market },
    );
    if (result.outcome === 'review') {
      throw new BadRequestException(result.reasons.join('. '));
    }
    await this.db.query(
      `UPDATE photo_listing_items SET sku = $2, part_number = $3, title = $4, outcome = $5,
              reasons = $6::jsonb, data = $7::jsonb, catalog_product_id = $8, listing_id = $9,
              updated_at = now() WHERE id = $1`,
      [
        itemId,
        item.sku,
        item.partNumber,
        result.title ?? null,
        result.outcome,
        JSON.stringify(result.reasons),
        JSON.stringify({ ...stored, item }),
        result.productId ?? null,
        result.listingId ?? null,
      ],
    );
    return { outcome: result.outcome, reasons: result.reasons };
  }
}

function emptyItem(partNumber: string): PhotoItem {
  return {
    sku: null,
    skuSource: 'none',
    partNumber,
    otherPartNumbers: [],
    brand: null,
    partName: null,
    position: null,
    vehicles: [],
    condition: 'used',
    description: null,
    color: null,
    material: null,
    countryOfOrigin: null,
    features: [],
    packedWeightKg: null,
    categoryId: null,
    comparableIds: [],
    photoIds: [],
    confidence: 'low',
    problems: [],
  };
}
