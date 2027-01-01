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
import type {
  HeartbeatDto,
  ResolveDto,
  VehicleResultDto,
} from './dto/photo-listings.dto.js';
import {
  NO_LISTED_VEHICLE,
  VEHICLES_NOT_CHECKED,
  anySamePart,
  blockingReasons,
  buildDescriptionHtml,
  carCodeVehicles,
  choosePrice,
  cleanSku,
  composeTitle,
  fitmentRows,
  marketCategory,
  listedModels,
  listedSpelling,
  partKey,
  readinessGaps,
  samePart,
  sellerSpecifics,
  shippingCost,
  shippingProfileFor,
  sisterMakes,
  titleNames,
  vehiclesFromTitles,
  votedCategory,
  withoutVehicleGaps,
  type MarketListing,
  type PhotoItem,
  type PhotoVehicle,
} from './photo-listings.rules.js';
import { pimImageBase } from '../pim/pim-sources.js';
import {
  FOLDER_SHOWN,
  FolderStickersService,
  type SheetFilter,
  IN_DAYS,
  UNREAD_IN_DAYS,
  shownParams,
} from './folder-stickers.service.js';
import {
  buildDriveSheet,
  driveSheetRows,
  issuedKey,
  onlyDays,
  settleSkus,
  type DriveSheetFolder,
  type SheetProduct,
} from './pipeline-sheet.js';
import { SET_PRODUCTION_DAYS } from './production-days.js';
import {
  cut,
  SHEET_UPLOADED,
  numberKey,
  parseSheet,
  samePartCells,
  withSheet,
  type SheetRow,
  type SheetUploaded,
} from './sheet.js';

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
/** The worker had this long to answer about a listing's vehicles. */
const VEHICLE_SEARCH_MINUTES = 30;
const VEHICLE_SEARCH_TRIES = 2;
const SOURCE = 'photo-listings';
const PAGE_SIZE = 50;
const MARKET = 'US';

export const CONDITIONS = {
  used: ['3000', 'Used'],
  new: ['1500', 'New other (see details)'],
  for_parts: ['7000', 'For parts or not working'],
} as const;

export type Outcome = 'created' | 'existing' | 'review' | 'dismissed';

/** A folder's part number as `numberKey` writes one. */
const FOLDER_KEY = `lower(regexp_replace(coalesce(f.linked_part_number, f.name), '[^A-Za-z0-9]', '', 'g'))`;
/** How long a running pipeline job holds its folders back. */
const PIPELINE_WAIT_HOURS = 6;
/** The product's number: an older listing's sticker may have been misread. */
const PRODUCT_NUMBER = `lower(regexp_replace(p.mpn, '[^A-Za-z0-9]', '', 'g'))`;
const NO_VEHICLES = `coalesce(p.fitment_data, '[]'::jsonb) IN ('[]'::jsonb, 'null'::jsonb)`;
/**
 * Listings whose vehicles may be filled: made by this feature (source $2), or
 * older ones found in a photo folder that have none. Never one on eBay.
 */
const VEHICLES_MAY_CHANGE = `
  i.data #>> '{vehicleSearch,done}' IS NULL
  AND l.status IN ('ready', 'draft') AND l."ebayListingId" IS NULL AND l."deletedAt" IS NULL
  AND NOT EXISTS (SELECT 1 FROM ebay_published_listings e
                   WHERE e.sku = i.sku AND e.listing_status = 'ACTIVE')
  AND ((i.outcome = 'created' AND p.source_file = $2)
       OR (i.outcome = 'existing' AND p.source_file IS DISTINCT FROM $2
           AND p.ebay_item_id IS NULL AND ${NO_VEHICLES}
           AND coalesce(p.vertical, 'automotive') = 'automotive'))`;
const VEHICLE_ROW = `i.id, i.data, i.reasons, i.title, p.id AS product_id, l.id AS listing_id,
  p.title AS product_title, NOT (${NO_VEHICLES}) AS has_fitment,
  p.source_file IS NOT DISTINCT FROM $2 AS own, p.mpn, p.brand, p.part_type`;

interface SheetRowRecord {
  id: string;
  sku: string | null;
  data: SheetRow;
}

/** The listing a sheet upload rewrites instead of making a new one. */
interface Target {
  productId: string;
  listingId: string | null;
  published: boolean;
  images: string[];
  ownImages: boolean;
}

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

export interface Stored {
  item: PhotoItem;
  market: MarketListing[];
  /** The search for vehicles of a listing that was made without any. */
  vehicleSearch?: {
    tries: number;
    askedAt?: string;
    /** Claude on the PC has it. */
    given?: boolean;
    /** Set when the search is over: where the vehicles come from, or why none. */
    done?: string;
  };
}

interface VehicleRow {
  id: string;
  data: Stored;
  reasons: string[];
  title: string | null;
  product_id: string;
  listing_id: string;
  product_title: string;
  has_fitment: boolean;
  /** Made by this feature; of others only the vehicles are written. */
  own: boolean;
  mpn: string | null;
  brand: string | null;
  part_type: string | null;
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
    private readonly folders: FolderStickersService,
  ) {}

  // ─── Queue ───────────────────────────────────────────────────

  /**
   * A new photo queues its folder only when an uploaded sheet asks for it
   * (owner, 2026-12-25: no enrichment just because photos arrived). Every other
   * folder is put on hold until a sheet names it.
   */
  @OnEvent(IMAGE_DRIVE_FILE_ADDED)
  async onFileAdded(event: ImageDriveFileAdded): Promise<void> {
    try {
      // Rows that waited for these photos now know their folder.
      const found = await this.db.query<unknown[]>(
        `WITH folder AS (
           SELECT f.id, ${FOLDER_KEY} AS key FROM image_drive_folders f WHERE f.id = $1
         ), linked AS (
           UPDATE photo_sheet_rows s
              SET folder_ids = array_append(s.folder_ids, folder.id), updated_at = now(),
                  status = CASE WHEN s.status = 'waiting' THEN 'queued' ELSE s.status END
             FROM folder
            WHERE coalesce(s.part_key,
                    (SELECT nullif(lower(regexp_replace(p.mpn, '[^A-Za-z0-9]', '', 'g')), '')
                       FROM catalog_products p WHERE p.sku = s.sku LIMIT 1)) = folder.key
              AND NOT (s.folder_ids @> ARRAY[folder.id])
           RETURNING s.id, s.status
         )
         SELECT 1 FROM photo_sheet_rows s, folder
          WHERE s.status IN ('waiting', 'queued')
            AND (s.folder_ids @> ARRAY[folder.id] OR s.part_key = folder.key)
         UNION ALL SELECT 1 FROM linked WHERE status = 'queued'
          LIMIT 1`,
        [event.folderId],
      );
      await this.db.query(
        `INSERT INTO photo_listing_jobs (folder_id, status, added_at, ready_at)
         VALUES ($1, $4, coalesce($3::timestamptz, now()), now() + make_interval(mins => $2))
         ON CONFLICT (folder_id) DO UPDATE SET
           added_at = greatest(photo_listing_jobs.added_at, EXCLUDED.added_at),
           status = CASE WHEN photo_listing_jobs.status IN ('queued', 'claimed')
                         THEN 'queued' ELSE EXCLUDED.status END,
           attempts = 0, claim_token = NULL,
           error = NULL, ready_at = EXCLUDED.ready_at, updated_at = now()`,
        [
          event.folderId,
          SETTLE_MINUTES,
          event.addedAt ?? null,
          found.length ? 'queued' : 'held',
        ],
      );
    } catch (err) {
      // Never fail an upload over this; "Add existing folders" catches it up.
      this.logger.error(
        `Could not queue folder ${event.folderId}: ${(err as Error).message}`,
      );
    }
  }

  // ─── Sheets ──────────────────────────────────────────────────

  /**
   * A sheet uploaded in the pipeline: keep its rows, find the Image Drive
   * folders that show them and queue those. The listings as they are now are
   * kept with each row, before the pipeline or the photos change them.
   */
  @OnEvent(SHEET_UPLOADED)
  async onSheetUploaded(event: SheetUploaded): Promise<void> {
    if (event.vertical !== 'automotive') return;
    try {
      const rows = parseSheet(event.buffer);
      if (!rows.length) return;
      const kept = await this.finishedBefore(rows);
      const input = JSON.stringify(
        rows.map((row) => ({
          row_no: row.rowNo,
          sku: row.sku,
          part_key: numberKey(row.partNumber) || null,
          data: row,
          finish: kept.get(row.sku ?? '')?.(row) ?? null,
        })),
      );
      const queued = await this.db.transaction(async (m) => {
        // A newer sheet replaces what an older one said about the same item.
        await m.query(
          `DELETE FROM photo_sheet_rows s
             USING jsonb_to_recordset($1::jsonb) AS n(sku text, part_key text)
            WHERE (n.sku IS NOT NULL AND s.sku = n.sku)
               OR (n.sku IS NULL AND s.sku IS NULL AND s.part_key = n.part_key)`,
          [input],
        );
        // By the folder a downloaded sheet names, else by the sticker read
        // earlier, else by the folder's part number: the sheet's, or the
        // catalogue's for the SKU.
        await m.query(
          `WITH folders AS MATERIALIZED (
             SELECT f.id, ${FOLDER_KEY} AS key FROM image_drive_folders f WHERE f.file_count > 0
           ), n AS (
             SELECT * FROM jsonb_to_recordset($1::jsonb)
               AS n(row_no int, sku text, part_key text, data jsonb, finish jsonb)
           ), found AS (
             SELECT n.*,
                    coalesce(
                      nullif(ARRAY(SELECT f.id FROM image_drive_folders f
                                    WHERE f.name = ANY(string_to_array(n.data->>'folder', ' | ')) AND f.file_count > 0
                                      AND f.id IN (SELECT folder_id FROM photo_folder_stickers
                                                    WHERE issued <> '{}')), '{}'),
                      nullif(ARRAY(SELECT j.folder_id FROM photo_listing_items i
                                     JOIN photo_listing_jobs j ON j.id = i.job_id
                                    WHERE i.sku = n.sku
                                   UNION
                                   SELECT s.folder_id FROM photo_folder_stickers s
                                    WHERE s.skus @> ARRAY[n.sku]), '{}'),
                      ARRAY(SELECT fo.id FROM folders fo
                             WHERE fo.key = coalesce(n.part_key,
                                     (SELECT nullif(lower(regexp_replace(p.mpn, '[^A-Za-z0-9]', '', 'g')), '')
                                        FROM catalog_products p WHERE p.sku = n.sku LIMIT 1)))
                    ) AS folder_ids
               FROM n
           )
           INSERT INTO photo_sheet_rows
             (pipeline_job_id, filename, row_no, sku, part_key, data, finish, folder_ids, status, before)
           SELECT $2, $3, f.row_no, f.sku, f.part_key, f.data, nullif(f.finish, 'null'), f.folder_ids,
                  CASE WHEN cardinality(f.folder_ids) > 0 THEN 'queued' ELSE 'waiting' END,
                  (SELECT jsonb_build_object(
                            'product', to_jsonb(p) - 'searchVector' - 'search_text',
                            'listings', (SELECT jsonb_agg(to_jsonb(l) - 'searchVector')
                                           FROM listing_records l
                                          WHERE l."customLabelSku" = f.sku AND l."deletedAt" IS NULL))
                     FROM catalog_products p WHERE p.sku = f.sku LIMIT 1)
             FROM found f`,
          [input, event.jobId, event.filename],
        );
        await m.query(
          `INSERT INTO photo_listing_jobs (folder_id, status, added_at, ready_at)
           SELECT DISTINCT unnest(folder_ids), 'queued', now(), now()
             FROM photo_sheet_rows WHERE pipeline_job_id = $1
           ON CONFLICT (folder_id) DO UPDATE SET
             status = 'queued', added_at = now(), ready_at = now(), attempts = 0,
             claim_token = NULL, error = NULL, updated_at = now()`,
          [event.jobId],
        );
        const [{ n }] = await m.query(
          `SELECT count(DISTINCT f)::int AS n FROM photo_sheet_rows, unnest(folder_ids) AS f
            WHERE pipeline_job_id = $1`,
          [event.jobId],
        );
        return n as number;
      });
      this.logger.log(
        `Sheet ${event.filename}: ${rows.length} rows, ${queued} photo folders queued`,
      );
    } catch (err) {
      // The pipeline upload itself must not fail over the photos.
      this.logger.error(
        `Could not map sheet ${event.filename} to Image Drive: ${(err as Error).message}`,
      );
    }
  }

  /**
   * Answers already paid for: a row uploaded again with the same facts about the
   * part is not asked about again. Price, quantity and photos may change.
   */
  private async finishedBefore(rows: SheetRow[]) {
    const old = await this.db.query<Array<{ sku: string; data: SheetRow; finish: unknown }>>(
      `SELECT sku, data, finish FROM photo_sheet_rows WHERE finish IS NOT NULL AND sku = ANY($1)`,
      [rows.map((row) => row.sku).filter(Boolean)],
    );
    return new Map(
      old.map(({ sku, data, finish }) => [
        sku,
        (row: SheetRow) => (samePartCells(data.cells, row.cells) ? finish : null),
      ]),
    );
  }

  /** Open sheet rows of these folders, newest first. */
  private sheetRows(folderIds: string[]) {
    return this.db.query<Array<SheetRowRecord & { folder_ids: string[] }>>(
      `SELECT id, sku, data, folder_ids FROM photo_sheet_rows
        WHERE folder_ids && $1::uuid[] AND status IN ('waiting', 'queued')
        ORDER BY created_at DESC, row_no`,
      [folderIds],
    );
  }

  // ─── Pipeline sheet ──────────────────────────────────────────

  /** Every folder the Image Drive page's search or dates match, as far as it is known. */
  /** Items found in the photos of those days, and only these photos. */
  async pipelineSheet(filter: SheetFilter): Promise<Buffer> {
    const found = await this.db.query<Array<DriveSheetFolder & { dayPhotos: string[] }>>(
      `WITH folders AS (
         SELECT f.id, f.name,
                CASE WHEN coalesce(nullif(f.linked_part_number, ''), f.name) ~ '[0-9]'
                     THEN coalesce(nullif(f.linked_part_number, ''), f.name) ELSE '' END AS "partNumber",
                ${FOLDER_KEY} AS key,
                CASE
                  WHEN f.file_count = 0 THEN 'No photos'
                  WHEN EXISTS (SELECT 1 FROM photo_listing_jobs j
                                 JOIN photo_listing_items i ON i.job_id = j.id
                                WHERE j.folder_id = f.id AND i.outcome = 'review') THEN 'Waiting for review'
                  ELSE coalesce((SELECT CASE j.status WHEN 'done' THEN 'Processed'
                                              WHEN 'failed' THEN 'Failed'
                                              WHEN 'queued' THEN 'Queued'
                                              WHEN 'claimed' THEN 'Queued' END
                                   FROM photo_listing_jobs j WHERE j.folder_id = f.id), 'Not processed')
                END AS status,
                ${UNREAD_IN_DAYS} AS unread,
                ARRAY(SELECT a.id FROM image_drive_assets a
                       WHERE a.folder_id = f.id AND a.deleted_at IS NULL AND ${IN_DAYS}) AS "dayPhotos"
           FROM image_drive_folders f
          WHERE ${FOLDER_SHOWN}
       ), catalogue AS (
         SELECT ${PRODUCT_NUMBER} AS key, array_agg(DISTINCT p.sku) AS skus
           FROM catalog_products p
          WHERE p.sku <> '' AND p.mpn <> '' AND coalesce(p.vertical, 'automotive') = 'automotive'
          GROUP BY 1
       ), items AS (
         SELECT j.folder_id, jsonb_agg(i.data -> 'item' ORDER BY i.updated_at DESC) AS items
           FROM photo_listing_items i JOIN photo_listing_jobs j ON j.id = i.job_id
          WHERE i.sku <> '' AND i.outcome <> 'dismissed'
          GROUP BY 1
       )
       SELECT fo.id, fo.name, fo."partNumber", fo.status, fo.unread, fo."dayPhotos",
              -- Read by the PC, which keeps no photo with a SKU.
              CASE WHEN d.facts = '[]' THEN d.skus ELSE '{}' END AS "stickerSkus",
              coalesce(c.skus, '{}') AS "catalogueSkus",
              coalesce(it.items, '[]') AS items,
              coalesce(d.facts, '[]') AS facts,
              (SELECT coalesce(jsonb_agg(one - 'market'), '[]')
                 FROM jsonb_array_elements(d.drafts) one) AS drafts
         FROM folders fo
         LEFT JOIN photo_folder_stickers d ON d.folder_id = fo.id
         LEFT JOIN items it ON it.folder_id = fo.id
         LEFT JOIN catalogue c ON c.key = fo.key AND fo."partNumber" <> ''
        ORDER BY fo.name`,
      shownParams(filter),
    );
    const settled = settleSkus(
      found,
      await this.folders.usedSkus(found.flatMap((f) => f.facts.flatMap((x) => x.skuOptions ?? []))),
    );
    const folders = settled.map((folder, i) => onlyDays(folder, found[i].dayPhotos));
    const skus = [...new Set(folders.flatMap((f) => f.stickerSkus))];
    const products = await this.db.query<SheetProduct[]>(
      `SELECT p.sku, p.title, p.mpn, p.oem_part_number AS oem, p.price::float AS price,
              p.quantity, p.category_id AS "categoryId", p.category_name AS "categoryName",
              EXISTS (SELECT 1 FROM listing_records l
                       WHERE l."customLabelSku" = p.sku AND l."deletedAt" IS NULL) AS listed
         FROM catalog_products p WHERE p.sku = ANY($1)`,
      [skus],
    );
    const photos = await this.db.query<Array<{ id: string; s3_key: string }>>(
      `SELECT id, s3_key FROM image_drive_assets WHERE folder_id = ANY($1) AND deleted_at IS NULL`,
      [folders.map((f) => f.id)],
    );
    // Through the app, so that the person checking the sheet can open them.
    const base = pimImageBase();
    const rows = driveSheetRows(
      folders,
      new Map(products.map((p) => [p.sku, p])),
      new Map(
        photos.map((p) => [p.id, base + p.s3_key.split('/').map(encodeURIComponent).join('/')]),
      ),
      await this.folders.lastUsed(skus),
    );
    await this.folders.issued(
      rows.flatMap(({ folderIds, cells, machine }) =>
        folderIds.map((folderId) => ({
          folderId,
          key: issuedKey(cells.SKU, cells['Part Number']),
          cells: machine as Record<string, string>,
        })),
      ),
    );
    return buildDriveSheet(rows);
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
          SELECT q.id FROM photo_listing_jobs q
           WHERE ((q.status = 'queued' AND q.ready_at <= now())
              OR (q.status = 'claimed' AND q.claimed_at < now() - make_interval(mins => $2)))
             -- The pipeline run of its sheet writes first, the photos after it.
             AND NOT EXISTS (
               SELECT 1 FROM photo_sheet_rows s
                 JOIN pipeline_jobs p ON p.id = s.pipeline_job_id
                WHERE s.folder_ids @> ARRAY[q.folder_id] AND s.status IN ('waiting', 'queued')
                  AND p.status NOT IN ('completed', 'failed', 'cancelled')
                  AND s.created_at > now() - make_interval(hours => $3))
           ORDER BY q.added_at DESC
           LIMIT $1 FOR UPDATE SKIP LOCKED)
        RETURNING j.id, j.claim_token, j.folder_id`,
      [limit, CLAIM_MINUTES, PIPELINE_WAIT_HOURS],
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
    const sheets = await this.sheetRows(folderIds);
    return {
      jobs: claimed.map((job) => {
        const sheet = sheets
          .filter((row) => row.folder_ids.includes(job.folder_id))
          .map(({ sku, data }) => ({ sku, ...data.cells }));
        const folder = folders.find((f) => f.id === job.folder_id);
        return {
          id: job.id,
          claimToken: job.claim_token,
          folderName: folder?.name ?? '',
          partNumber: folder?.linked ?? folder?.name ?? '',
          notes: folder?.notes ?? null,
          /** Rows of an uploaded sheet: these items are enriched again. */
          sheet,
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
   * own titles agree on, else the car the number itself names, as rows of
   * eBay's vehicle list.
   */
  async vehiclesFor(
    numbers: Array<string | null>,
    market: MarketListing[],
    /** Also for parts that cars share, where the list may be incomplete. */
    anyCarCode = false,
  ) {
    const own = await this.db.query<Array<{ title: string }>>(
      // Titles this feature wrote came from the same listings: no second voice.
      `SELECT title FROM catalog_products
        WHERE coalesce(vertical, 'automotive') = 'automotive' AND mpn_normalized = ANY($1)
          AND source_file IS DISTINCT FROM $2
        ORDER BY "createdAt" DESC LIMIT 10`,
      [
        [...new Set(numbers.map(partKey).filter((key) => key.length >= 7))],
        SOURCE,
      ],
    );
    let checked = await this.checkVehicles(
      vehiclesFromTitles(
        // All of ours are one voice: vehicles were often copied between them.
        [...market, ...own.map((o) => ({ title: o.title, seller: ' us' }))],
        numbers,
        await this.models(),
      ),
    );
    if (!checked.known) {
      const named = numbers
        .map((number) => carCodeVehicles(number))
        .find(({ vehicles, body }) => vehicles.length && (body || anyCarCode));
      if (named) checked = await this.checkVehicles(named.vehicles);
    }
    return { ...checked, vehicles: checked.vehicles.slice(0, checked.known) };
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
  marketDayKey(): string {
    const start = new Date(Date.now() - 8 * 3_600_000);
    return `photo-listings:market:${start.toISOString().slice(0, 10)}`;
  }

  /** eBay searches this feature has left today. */
  async canSearch(): Promise<boolean> {
    return (Number(await this.redis.get(this.marketDayKey())) || 0) < MARKET_SEARCHES_PER_DAY;
  }

  /** Up to 25 used and new parts by other sellers; empty when eBay is not to be asked. */
  async searchEbay(query: string): Promise<MarketListing[]> {
    return (await this.lookUp(query)).listings;
  }

  /**
   * Everything one search tells about a number: prices with shipping, titles,
   * descriptions, categories and the item specifics the sellers filled in.
   * `asked` is false when eBay gave no answer: that says nothing about the number.
   */
  async lookUp(
    query: string,
  ): Promise<{ listings: MarketListing[]; specifics: Record<string, string>; asked: boolean }> {
    const nothing = { listings: [], specifics: {}, asked: false };
    const day = this.marketDayKey();
    const used = await this.redis.incr(day);
    if (used === 1) await this.redis.expire(day, 172_800);
    if (used > MARKET_SEARCHES_PER_DAY) return nothing;
    try {
      const result = await this.browse.search({
        q: query,
        categoryIds: '6028',
        limit: 40,
        marketplaceId: 'EBAY_US',
        fieldgroups: 'EXTENDED,ASPECT_REFINEMENTS',
        retryOnRateLimit: false,
      });
      const items = result.itemSummaries ?? [];
      const legacy = (itemId: string) => itemId.split('|')[1] ?? itemId;
      const own = await this.db.query<Array<{ id: string }>>(
        `SELECT DISTINCT ebay_item_id AS id FROM ebay_published_listings WHERE ebay_item_id = ANY($1)`,
        [items.map((i) => legacy(i.itemId))],
      );
      const ownIds = new Set(own.map((o) => o.id));
      const listings = items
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
          shipping: shippingCost(i.shippingOptions),
          description: cut(i.shortDescription?.replace(/\s+/g, ' ').trim(), 400),
        }));
      return { listings, specifics: sellerSpecifics(result.refinement), asked: true };
    } catch (err) {
      this.logger.warn(
        `eBay search for ${query} failed: ${(err as Error).message}`,
      );
      return nothing;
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
    const sheet = await this.sheetRows([job.folder_id]);
    const applied = new Set<string>();
    // A sheet that names SKUs speaks for those only; the rest is left alone.
    const bySku = sheet.length > 0 && sheet.every((row) => row.sku);
    for (const item of items) {
      const sku = cleanSku(item.sku);
      if (sku && seen.has(sku)) continue;
      if (sku) seen.add(sku);
      const row =
        sheet.find((r) => r.sku && r.sku === sku) ??
        sheet.find(
          (r) => !r.sku && samePart(r.data.partNumber, item.partNumber ?? job.name),
        );
      if (bySku && !row && sku) continue;
      const result = await this.decide(job, { item: { ...item, sku }, market }, row);
      await this.record(id, { item: { ...item, sku }, market }, result);
      if (row) {
        applied.add(row.id);
        await this.closeSheetRow(
          row.id,
          result.outcome === 'review' ? 'review' : 'done',
          result.reasons,
        );
      }
      outcomes.push({ sku, outcome: result.outcome, reasons: result.reasons });
    }
    for (const row of sheet.filter((r) => !applied.has(r.id))) {
      await this.closeSheetRow(row.id, 'review', [
        `${row.sku ?? row.data.partNumber} was not seen in the photos of folder ${job.name}`,
      ]);
    }
    if (!items.length) {
      await this.record(
        id,
        { item: emptyItem(job.linked_part_number ?? job.name), market },
        { outcome: 'review', reasons: ['No part found in the photos'] },
      );
    }
    await this.db
      .query(`${SET_PRODUCTION_DAYS} WHERE i.job_id = $1`, [id])
      .catch((err: Error) =>
        // A day folder such as "31 FEB 2026" must not cost the finished answer.
        this.logger.warn(`No studio day for ${job.name}: ${err.message}`),
      );
    await this.db.query(
      `UPDATE photo_listing_jobs SET status = 'done', claim_token = NULL, error = NULL, updated_at = now()
        WHERE id = $1 AND claim_token = $2`,
      [id, token],
    );
    return { outcomes };
  }

  async closeSheetRow(id: string, status: string, reasons: string[]) {
    await this.db.query(
      `UPDATE photo_sheet_rows SET status = $2, reasons = $3::jsonb, updated_at = now() WHERE id = $1`,
      [id, status, JSON.stringify(reasons)],
    );
  }

  private async decide(
    job: Pick<JobRow, 'folder_id' | 'name' | 'linked_part_number'>,
    { item: seen, market }: Stored,
    sheet?: SheetRowRecord,
  ): Promise<{
    outcome: Outcome;
    reasons: string[];
    title?: string;
    productId?: string;
    listingId?: string;
  }> {
    const folderNumber = job.linked_part_number ?? job.name;
    const item = sheet ? withSheet(seen, sheet.data) : seen;
    const numbers = [item.partNumber, folderNumber, ...item.otherPartNumbers];
    const asked = sheet?.data.partNumber;
    if (
      asked &&
      seen.partNumber &&
      !anySamePart([asked], [seen.partNumber, ...seen.otherPartNumbers])
    ) {
      return {
        outcome: 'review',
        reasons: [
          `The sheet says ${asked}, but the part shows ${seen.partNumber}. Nothing was changed.`,
        ],
      };
    }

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
        if (sheet && row.product_id) {
          const reasons = blockingReasons(item);
          if (reasons.length) return { outcome: 'review', reasons };
          const images = row.images ?? [];
          return this.create(job.folder_id, item, market, sheet.data, {
            productId: row.product_id,
            listingId: row.listing_id,
            published: row.published,
            images,
            ownImages: row.source_file === SOURCE,
          });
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
      !sheet &&
      item.partNumber &&
      !numbers.slice(1).some((n) => samePart(n, item.partNumber))
    ) {
      reasons.push(
        `The part shows ${item.partNumber}, but the folder is named ${folderNumber}`,
      );
    }
    if (reasons.length) return { outcome: 'review', reasons };
    return this.create(job.folder_id, item, market, sheet?.data);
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
  async photoUrls(folderId: string, ids: string[]): Promise<string[]> {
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
    sheet?: SheetRow,
    target?: Target,
  ) {
    // The sheet's vehicles, then eBay's vehicle list, then Claude's research.
    let checked = sheet?.vehicles.length
      ? await this.checkVehicles(sheet.vehicles)
      : await this.vehiclesFor([input.partNumber], market);
    let vehicleBasis = sheet?.vehicles.length
      ? 'sheet'
      : checked.known
        ? 'vehicle list'
        : 'Claude';
    if (!checked.known && vehicleBasis === 'sheet') {
      checked = await this.vehiclesFor([input.partNumber], market);
      vehicleBasis = checked.known ? 'vehicle list' : 'Claude';
    }
    if (!checked.known) {
      checked = await this.checkVehicles(
        input.vehicles.filter((v) => v.yearTo >= v.yearFrom),
      );
      if (!checked.known) {
        const named = await this.vehiclesFor([input.partNumber], market, true);
        if (named.known) [checked, vehicleBasis] = [named, 'vehicle list'];
      }
    }
    const item: PhotoItem = {
      ...input,
      brand: normalizeBrand(input.brand!.trim()),
      // The title names the first one: one eBay knows, with the years it knows.
      vehicles: checked.vehicles,
    };
    const fitment = checked.accepted;
    const sku = item.sku!;
    const title = sheet?.title ?? composeTitle(item);
    const urls = await this.photoUrls(folderId, item.photoIds);
    const [conditionId, conditionLabel] = CONDITIONS[item.condition];
    const chosen = choosePrice(market, item.comparableIds, item.partNumber);
    const price = sheet?.price ?? chosen.price;
    const priceBasis = sheet?.price ? 'sheet' : chosen.basis;
    const quantity = sheet?.quantity ?? 1;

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
      gaps.push(checked.unavailable ? VEHICLES_NOT_CHECKED : NO_LISTED_VEHICLE);
    }
    const ready = gaps.length === 0;
    const description = buildDescriptionHtml(item);
    const oem = [item.partNumber, ...item.otherPartNumbers]
      .filter(Boolean)
      .join(', ');
    const teamId = await this.studioTeam();
    const shippingProfile = shippingProfileFor(
      item.packedWeightKg,
      sheet?.weightKg ? 1 : undefined,
    );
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
          quantity,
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
          quantity: String(quantity),
          quantityNum: quantity,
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

    if (target) {
      await this.rewrite(target, sheet!, {
        product: {
          title,
          titleNormalized: title.toLowerCase(),
          description,
          categoryId: category.categoryId,
          categoryName: category.categoryName,
          conditionId,
          conditionLabel,
          mpn: item.partNumber,
          mpnNormalized: item.partNumber!.toLowerCase().replace(/[\s-]/g, ''),
          brand: item.brand,
          brandNormalized: item.brand!.toLowerCase(),
          partType: item.partName,
          placement: item.position,
          material: item.material,
          features: item.features.join(', ') || null,
          countryOfOrigin: item.countryOfOrigin,
          oemPartNumber: oem,
          weight: item.packedWeightKg,
          fitmentData: fitment.length ? fitment : null,
          fitmentRows: fitment.length ? fitment : null,
          fitmentStatus: fitment.length ? 'validated' : null,
          donorMake: item.vehicles[0]?.make ?? null,
          donorModel: item.vehicles[0]?.model ?? null,
        },
        listing: {
          title,
          description,
          categoryId: category.categoryId,
          categoryName: category.categoryName,
          conditionId,
          conditionLabel,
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
        },
        urls,
        warnings: gaps,
      });
      return {
        outcome: 'existing' as const,
        reasons: [
          'Updated from the sheet and photos',
          ...(target.published ? ['Live on eBay: the eBay listing was not changed'] : []),
          ...gaps,
        ],
        title,
        productId: target.productId,
        listingId: target.listingId ?? undefined,
      };
    }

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
   * Writes a sheet's enrichment over an existing listing. Nothing known is
   * blanked; price and quantity change only when the sheet gives them; nothing
   * is sent to eBay.
   */
  private async rewrite(
    target: Target,
    sheet: SheetRow,
    next: {
      product: Record<string, unknown>;
      listing: Record<string, unknown>;
      urls: string[];
      warnings: string[];
    },
  ) {
    const filled = (values: Record<string, unknown>) =>
      Object.fromEntries(
        Object.entries(values).filter(([, v]) => v !== null && v !== undefined && v !== ''),
      );
    const current = target.images;
    const images = (
      target.ownImages || !current.length
        ? [...new Set([...next.urls, ...current])]
        : [...new Set([...current, ...next.urls])]
    ).slice(0, 24);
    await this.db.transaction(async (m) => {
      await m.getRepository(CatalogProduct).update(target.productId, {
        ...filled(next.product),
        ...(images.length ? { imageUrls: images } : {}),
        ...(sheet.price ? { price: sheet.price } : {}),
        ...(sheet.quantity ? { quantity: sheet.quantity } : {}),
        optimizationWarnings: next.warnings.map((message) => ({ message })),
      } as never);
      if (!target.listingId) return;
      await m.getRepository(ListingRecord).update(target.listingId, {
        ...filled(next.listing),
        ...(images.length ? { itemPhotoUrl: images.join('|') } : {}),
        ...(sheet.price
          ? { startPrice: sheet.price.toFixed(2), startPriceNum: sheet.price }
          : {}),
        ...(sheet.quantity
          ? { quantity: String(sheet.quantity), quantityNum: sheet.quantity }
          : {}),
      } as never);
    });
    this.syncPimSoon(target.productId);
  }

  // ─── Vehicles of listings made without them ──────────────────

  /**
   * Listings that still need vehicles: this feature's, then older ones found in
   * a photo folder. What eBay's vehicle list settles is written right away; the
   * rest goes to Claude on the PC. Listings of this feature from before the
   * list came first are looked at once as well.
   */
  async vehicleTasks(limit: number) {
    const tasks: Array<Record<string, unknown>> = [];
    let settled = 0;
    let more = true;
    // The list settles many without the PC: look a bit further than asked.
    for (let round = 0; round < 3 && tasks.length < limit; round++) {
      const [rows] = await this.db.query<[VehicleRow[], number]>(
        `UPDATE photo_listing_items i
            SET data = jsonb_set(i.data, '{vehicleSearch}', jsonb_build_object(
                  'tries', coalesce((i.data #>> '{vehicleSearch,tries}')::int, 0) + 1,
                  'askedAt', now()))
           FROM catalog_products p, listing_records l
          WHERE p.id = i.catalog_product_id AND l.id = i.listing_id
            AND i.id IN (
              SELECT i.id FROM photo_listing_items i
                JOIN catalog_products p ON p.id = i.catalog_product_id
                JOIN listing_records l ON l.id = i.listing_id
               WHERE ${VEHICLES_MAY_CHANGE}
                 AND (${NO_VEHICLES}
                      OR p.vertical_attributes ->> '_photoVehicleBasis' IS NULL)
                 AND coalesce((i.data #>> '{vehicleSearch,tries}')::int, 0) < $3
                 AND coalesce((i.data #>> '{vehicleSearch,askedAt}')::timestamptz, '-infinity')
                     < now() - make_interval(mins => $4)
               ORDER BY i.outcome = 'existing', i.created_at DESC
               LIMIT $1 FOR UPDATE OF i SKIP LOCKED)
         RETURNING ${VEHICLE_ROW}`,
        [
          limit - tasks.length,
          SOURCE,
          VEHICLE_SEARCH_TRIES,
          VEHICLE_SEARCH_MINUTES,
        ],
      );
      more = rows.length > 0;
      if (!more) break;
      for (const row of rows) {
        // An older listing was only recognised by its sticker: what the part
        // is stands in the catalogue, and nobody searched eBay for it yet.
        const item: PhotoItem = row.own
          ? row.data.item
          : {
              ...row.data.item,
              partNumber: row.mpn,
              brand: row.brand,
              partName: row.part_type ?? row.product_title,
            };
        const market =
          row.own || !row.mpn
            ? row.data.market
            : await this.searchEbay(row.mpn);
        const checked = await this.vehiclesFor(
          [item.partNumber],
          market,
          // Claude has not looked at an older one yet: it may know more cars.
          row.own && !row.has_fitment,
        );
        if (checked.known) {
          await this.setVehicles(row, checked, 'vehicle list');
          settled++;
          continue;
        }
        if (row.has_fitment) {
          // Claude's research stands: the list has nothing better.
          await this.endVehicleSearch(row, 'kept', 'Claude');
          continue;
        }
        // Found before, but under a name eBay spells differently.
        const before = await this.checkVehicles(item.vehicles);
        if (before.known) {
          await this.setVehicles(row, before, 'Claude');
          settled++;
          continue;
        }
        // Another item with this number: one search serves both.
        const twin = await this.vehicleTwin(row);
        if (twin?.done) {
          const same = await this.checkVehicles(twin.vehicles);
          if (same.known) {
            await this.setVehicles(row, same, twin.done);
            settled++;
          } else await this.endVehicleSearch(row, twin.done);
          continue;
        }
        if (twin) continue;
        const models = await this.modelYears(sisterMakes(item.brand));
        if (!Object.keys(models).length) {
          await this.endVehicleSearch(
            row,
            `eBay’s US vehicle list has no ${item.brand}`,
          );
        } else {
          await this.db.query(
            `UPDATE photo_listing_items
                SET data = jsonb_set(data, '{vehicleSearch,given}', 'true') WHERE id = $1`,
            [row.id],
          );
          tasks.push({
            id: row.id,
            partNumber: item.partNumber,
            otherPartNumbers: item.otherPartNumbers,
            partName: item.partName,
            position: item.position,
            brand: item.brand,
            description: item.description,
            market: market.map(({ id, title }) => ({ id, title })),
            models,
          });
        }
      }
    }
    return { tasks, settled, more };
  }

  /** An item with the same number whose search is done or under way. */
  private async vehicleTwin(
    row: VehicleRow,
  ): Promise<{ done: string | null; vehicles: PhotoVehicle[] } | null> {
    const [twin] = await this.db.query<
      Array<{ done: string | null; vehicles: PhotoVehicle[] }>
    >(
      `SELECT coalesce(i.data #>> '{vehicleSearch,done}',
                       CASE WHEN NOT (${NO_VEHICLES})
                            THEN p.vertical_attributes ->> '_photoVehicleBasis' END) AS done,
              i.data #> '{item,vehicles}' AS vehicles
         FROM photo_listing_items i JOIN catalog_products p ON p.id = i.catalog_product_id
        WHERE i.outcome IN ('created', 'existing') AND i.id <> $1 AND ${PRODUCT_NUMBER} = $2
          AND ((i.data #>> '{vehicleSearch,given}' = 'true'
                AND (i.data #>> '{vehicleSearch,done}' IS NOT NULL
                     OR (i.data #>> '{vehicleSearch,askedAt}')::timestamptz
                        > now() - make_interval(mins => $3)))
               OR (p.source_file = $4 AND NOT (${NO_VEHICLES})
                   AND p.vertical_attributes ->> '_photoVehicleBasis' IS NOT NULL))
        ORDER BY jsonb_array_length(i.data #> '{item,vehicles}') DESC, 1 NULLS LAST LIMIT 1`,
      [row.id, numberKey(row.mpn), VEHICLE_SEARCH_MINUTES, SOURCE],
    );
    return twin ?? null;
  }

  async saveVehicles(itemId: string, dto: VehicleResultDto) {
    const rows = await this.db.query<VehicleRow[]>(
      `SELECT ${VEHICLE_ROW}
         FROM photo_listing_items i
         JOIN catalog_products p ON p.id = i.catalog_product_id
         JOIN listing_records l ON l.id = i.listing_id
        WHERE ${VEHICLES_MAY_CHANGE} AND ${NO_VEHICLES}
          AND ${PRODUCT_NUMBER} =
              (SELECT ${PRODUCT_NUMBER} FROM photo_listing_items one
                 JOIN catalog_products p ON p.id = one.catalog_product_id
                WHERE one.id = $1)`,
      [itemId, SOURCE],
    );
    if (!rows.length) {
      throw new ConflictException('This listing no longer needs vehicles');
    }
    // The number system alone counts only when Claude would rely on it.
    const supported = dto.vehicles.filter(
      (v) => v.yearTo >= v.yearFrom && (dto.sure || v.evidence !== 'number'),
    );
    const checked = await this.checkVehicles(
      supported.map(({ make, model, yearFrom, yearTo }) => ({
        make,
        model,
        yearFrom,
        yearTo,
      })),
    );
    if (checked.unavailable && !checked.known) {
      throw new ConflictException('eBay’s vehicle list is not available');
    }
    // Nothing found: the car the number names is still better than none.
    const settled = checked.known
      ? checked
      : await this.vehiclesFor([rows[0].mpn], [], true);
    const basis = checked.known ? 'Claude' : 'vehicle list';
    for (const row of rows) {
      if (settled.known) await this.setVehicles(row, settled, basis);
      else await this.endVehicleSearch(row, dto.reason || 'Nothing found');
    }
    return {
      vehicles: settled.vehicles.slice(0, settled.known),
      listings: rows.length,
    };
  }

  /**
   * Write settled vehicles to the listing. The title follows unless a person
   * changed it; of an older listing nothing but the vehicles is touched.
   */
  private async setVehicles(
    row: VehicleRow,
    checked: {
      accepted: Record<string, unknown>[];
      vehicles: PhotoVehicle[];
      known: number;
    },
    basis: string,
  ): Promise<void> {
    const vehicles = checked.vehicles.slice(0, checked.known);
    if (!row.own) return this.setOlderVehicles(row, checked, basis);
    const item: PhotoItem = { ...row.data.item, vehicles };
    const brand = normalizeBrand((item.brand ?? '').trim());
    const edited = row.product_title !== row.title;
    const title = edited ? row.product_title : composeTitle({ ...item, brand });
    const gaps = withoutVehicleGaps(row.reasons);
    const fitment = JSON.stringify(checked.accepted);
    const [first] = vehicles;
    await this.db.transaction(async (m) => {
      await m.query(
        `UPDATE catalog_products SET fitment_data = $2::jsonb, fitment_rows = $2::jsonb,
                fitment_status = 'validated', donor_make = $3, donor_model = $4,
                title = $5, title_normalized = lower($5), manual_review = $6,
                optimization_warnings = $7::jsonb,
                vertical_attributes = coalesce(vertical_attributes, '{}'::jsonb)
                  || jsonb_build_object('_photoVehicleBasis', $8::text),
                "updatedAt" = now()
          WHERE id = $1`,
        [
          row.product_id,
          fitment,
          first.make,
          first.model,
          title,
          gaps.length > 0,
          JSON.stringify(gaps.map((message) => ({ message }))),
          basis,
        ],
      );
      await m.query(
        `UPDATE listing_records SET title = $2, "extractedMake" = $3, "extractedModel" = $4,
                status = CASE WHEN status = 'draft' AND $5::boolean THEN 'ready' ELSE status END,
                "updatedAt" = now()
          WHERE id = $1`,
        [
          row.listing_id,
          title,
          first.make,
          first.model,
          row.reasons.length > 0 && gaps.length === 0,
        ],
      );
      await m.query(
        `UPDATE photo_listing_items SET title = $2, reasons = $3::jsonb, updated_at = now(),
                data = jsonb_set(jsonb_set(data, '{item,vehicles}', $4::jsonb),
                                 '{vehicleSearch,done}', to_jsonb($5::text))
          WHERE id = $1`,
        [
          row.id,
          edited ? row.title : title,
          JSON.stringify(gaps),
          JSON.stringify(vehicles),
          basis,
        ],
      );
    });
    this.syncPimSoon(row.product_id);
  }

  private async setOlderVehicles(
    row: VehicleRow,
    checked: {
      accepted: Record<string, unknown>[];
      vehicles: PhotoVehicle[];
      known: number;
    },
    basis: string,
  ): Promise<void> {
    const vehicles = checked.vehicles.slice(0, checked.known);
    await this.db.transaction(async (m) => {
      await m.query(
        `UPDATE catalog_products p SET fitment_data = $2::jsonb, fitment_rows = $2::jsonb,
                fitment_status = 'validated',
                vertical_attributes = coalesce(vertical_attributes, '{}'::jsonb)
                  || jsonb_build_object('_photoVehicleBasis', $3::text),
                "updatedAt" = now()
          WHERE id = $1 AND ${NO_VEHICLES}`,
        [row.product_id, JSON.stringify(checked.accepted), basis],
      );
      await m.query(
        `UPDATE photo_listing_items SET updated_at = now(),
                data = jsonb_set(jsonb_set(data, '{item,vehicles}', $2::jsonb),
                                 '{vehicleSearch,done}', to_jsonb($3::text))
          WHERE id = $1`,
        [row.id, JSON.stringify(vehicles), basis],
      );
    });
    this.syncPimSoon(row.product_id);
  }

  private async endVehicleSearch(
    row: VehicleRow,
    note: string,
    basis?: string,
  ): Promise<void> {
    await this.db.query(
      `UPDATE photo_listing_items
          SET data = jsonb_set(data, '{vehicleSearch,done}', to_jsonb($2::text))
        WHERE id = $1`,
      [row.id, note.slice(0, 1000)],
    );
    if (basis) {
      await this.db.query(
        `UPDATE catalog_products SET vertical_attributes =
                coalesce(vertical_attributes, '{}'::jsonb) || jsonb_build_object('_photoVehicleBasis', $2::text)
          WHERE id = $1`,
        [row.product_id, basis],
      );
    }
  }

  /** Models of these makes with the years eBay's vehicle list has them. */
  async modelYears(
    makes: string[],
  ): Promise<Record<string, Record<string, string>>> {
    const rows = await this.db.query<
      Array<{ make: string; model: string; first: number; last: number }>
    >(
      `SELECT make, model, min(year)::int AS first, max(year)::int AS last
         FROM ebay_mvl_entries
        WHERE marketplace = 'US' AND year >= 1985 AND make = ANY($1)
        GROUP BY make, model ORDER BY make, model`,
      [makes],
    );
    const models: Record<string, Record<string, string>> = {};
    for (const { make, model, first, last } of rows) {
      (models[make] ??= {})[model] = `${first}-${last}`;
    }
    return models;
  }

  /**
   * Rows eBay's vehicle list knows, and the vehicles with the ones it knows
   * first, cut to the years it knows.
   */
  async checkVehicles(vehicles: PhotoVehicle[]): Promise<{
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
    const listed = vehicles.length ? await this.models() : new Map();
    for (const given of vehicles) {
      const vehicle = {
        ...given,
        model: listedSpelling(given, listed as Map<string, string[]>),
      };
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

  async record(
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
  syncPimSoon(productId: string): void {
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
    const sheet = await this.db.query<Array<{ status: string; n: number }>>(
      `SELECT status, count(*)::int AS n FROM photo_sheet_rows GROUP BY status`,
    );
    const raw = await this.redis.get(HEARTBEAT_KEY);
    return {
      sheet: Object.fromEntries(sheet.map((r) => [r.status, r.n])),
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
        `UPDATE photo_sheet_rows SET status = 'queued', updated_at = now()
          WHERE folder_ids @> ARRAY[$1::uuid] AND status = 'review'`,
        [row.folder_id],
      );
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
    // Its sheet row still counts, but what the person just typed wins.
    const [sheet] = await this.db.query<SheetRowRecord[]>(
      `SELECT id, sku, data FROM photo_sheet_rows
        WHERE folder_ids @> ARRAY[$1::uuid] AND sku = $2 LIMIT 1`,
      [row.folder_id, item.sku],
    );
    if (sheet) {
      sheet.data = {
        ...sheet.data,
        ...(dto.partNumber?.trim() ? { partNumber: null } : {}),
        ...(dto.brand?.trim() ? { brand: null } : {}),
        ...(dto.partName?.trim() ? { partName: null } : {}),
      };
    }
    const result = await this.decide(
      {
        folder_id: row.folder_id,
        name: number ?? row.name,
        linked_part_number: number,
      },
      { item, market: stored.market },
      sheet,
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
    if (sheet) await this.closeSheetRow(sheet.id, 'done', result.reasons);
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
