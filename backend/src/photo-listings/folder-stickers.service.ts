import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { PHOTO_DATE } from '../storage/entities/image-drive-asset.entity.js';
import {
  IMAGE_DRIVE_FILE_ADDED,
  ImageDriveService,
  type ImageDriveFileAdded,
} from '../storage/image-drive.service.js';
import { StickerPhotosService } from '../storage/sticker-photos.service.js';
import type { PhotoFacts } from './photo-facts.js';
import type { UsedSku } from './pipeline-sheet.js';
import { cleanSku } from './photo-listings.rules.js';
import type { SheetDraft } from './sheet-draft.js';

/**
 * The PC reads no folder whose photos came before this day: the owner put 4,000
 * of them on hold on 2026-12-21. The server reads only what it is asked for.
 */
const READ_SINCE = '2026-12-25';
const CLAIM_MINUTES = 30;
const MAX_ATTEMPTS = 3;
/** A folder that failed is left alone this long before the next try. */
const RETRY_MINUTES = 5;

/** The newest photo whose sticker was looked for: here, or when the folder was processed. */
const READ_THROUGH = `greatest(
  (SELECT s.read_through FROM photo_folder_stickers s WHERE s.folder_id = f.id),
  (SELECT max(i.created_at) FROM photo_listing_items i
     JOIN photo_listing_jobs ij ON ij.id = i.job_id WHERE ij.folder_id = f.id))`;

const DAY_OF = (photo: string) =>
  `(${photo === 'a' ? PHOTO_DATE : PHOTO_DATE.replace(/\ba\./g, `${photo}.`)} AT TIME ZONE 'Asia/Karachi')::date`;

/**
 * Photos of folder `f` nobody read a sticker from yet: those that came after the
 * last reading, and those of a day of which no photo was read or is in a described listing.
 * A folder holds one unit per day it was photographed, so a listing made of one
 * unit says nothing about the others (132 rows stayed blank in December 2026).
 */
const UNREAD_PHOTOS = `
  FROM image_drive_assets a
 WHERE a.folder_id = f.id AND a.deleted_at IS NULL
   AND (a.created_at > coalesce(${READ_THROUGH}, '-infinity')
        OR NOT EXISTS (
          SELECT 1 FROM image_drive_assets n
           WHERE n.folder_id = f.id AND ${DAY_OF('n')} = ${DAY_OF('a')}
             AND (EXISTS (SELECT 1 FROM photo_folder_stickers nr
                           WHERE nr.folder_id = f.id AND n.id = ANY(nr.read_ids))
               OR EXISTS (SELECT 1 FROM photo_listing_items ni
                            JOIN photo_listing_jobs nj ON nj.id = ni.job_id
                           WHERE nj.folder_id = f.id
                             AND ni.data #>> '{item,partName}' <> ''
                             AND ni.data #> '{item,photoIds}' @> to_jsonb(n.id::text)))))
   AND NOT EXISTS (SELECT 1 FROM photo_folder_stickers r
                    WHERE r.folder_id = f.id AND a.id = ANY(r.read_ids))`;

/** SQL condition: folder `f` has photos whose sticker nobody read yet. */
const HAS_UNREAD_PHOTOS = `EXISTS (SELECT 1 ${UNREAD_PHOTOS})`;

/** SQL condition: folder `f` was read, but its row waits for the eBay lookup. */
const UNDRAFTED = `EXISTS (SELECT 1 FROM photo_folder_stickers d
  WHERE d.folder_id = f.id AND d.drafted_at IS NULL AND d.facts <> '[]'::jsonb)`;

/** The folders of a sheet: always a day or two, by the photos' upload date (`PHOTO_DATE`). */
export interface SheetFilter {
  q?: string;
  from: string;
  to: string;
}

/** What is on record about a SKU that was in a sheet before. */
export interface LastUsed {
  exported: string | Date | null;
  uploaded: string | Date | null;
  /** The uploaded row as the person left it; `empty` are the cells left empty. */
  cells: Record<string, string> | null;
  empty: string[] | null;
}

/** SQL condition: photo `a` was uploaded in the days asked for ($2 to $3). */
export const IN_DAYS = `${PHOTO_DATE} >= $2::timestamptz AND ${PHOTO_DATE} < $3::timestamptz`;
/** SQL condition: folder `f` has photos of those days nobody read yet. */
export const UNREAD_IN_DAYS = `EXISTS (SELECT 1 ${UNREAD_PHOTOS} AND ${IN_DAYS})`;

/** SQL condition on folder `f`: what the Image Drive page shows ($1 search, $2 from, $3 to). */
export const FOLDER_SHOWN = `
      ($1::text IS NULL OR (f.file_count > 0 AND (
            f.name_normalized LIKE '%' || $1 || '%'
         OR f.linked_part_number_normalized LIKE '%' || $1 || '%')))
  AND f.id IN (SELECT a.folder_id FROM image_drive_assets a WHERE a.deleted_at IS NULL AND ${IN_DAYS})`;

/** Matched as the page's search matches: it ignores spaces and dashes. */
export const shownParams = (filter: SheetFilter) => [
  filter.q?.trim() ? ImageDriveService.normalizePartNumber(filter.q) : null,
  filter.from,
  filter.to,
];

export interface FolderWork {
  id: string;
  name: string;
  partNumber: string;
  /** Asked for and not read yet; empty when only the eBay lookup is missing. */
  photos: Array<{ id: string; filename: string; addedAt: string; key: string; day?: string }>;
  /** On record: what was read and looked up before is not paid for again. */
  facts: PhotoFacts[];
  drafts: SheetDraft[];
  /** When the newest photo read before was added. */
  readUntil: string | null;
}

/**
 * Reads the photos of folders on hold, so the pipeline sheet can be filled in.
 * No listing is made or changed: that still waits for an uploaded sheet.
 */
@Injectable()
export class FolderStickersService {
  private readonly logger = new Logger(FolderStickersService.name);

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly stickerPhotos: StickerPhotosService,
  ) {}

  /** New photos give a folder that could not be read another chance. */
  @OnEvent(IMAGE_DRIVE_FILE_ADDED)
  async onFileAdded(event: ImageDriveFileAdded): Promise<void> {
    await this.db
      .query(
        `UPDATE photo_folder_stickers SET attempts = 0 WHERE folder_id = $1 AND attempts > 0`,
        [event.folderId],
      )
      .catch((err: Error) => this.logger.error(err.message));
  }

  /** Newest folders first, each with only the photos not read yet. */
  async claim(limit: number) {
    const claimed = await this.db.transaction(async (m) => {
      // One claim at a time: two at once would pick the same folder, and the
      // one that loses would tell the worker that nothing is left.
      await m.query(
        `SELECT pg_advisory_xact_lock(hashtext('photo-folder-stickers'))`,
      );
      return m.query<Array<{ folder_id: string }>>(
        `WITH due AS (
         SELECT j.folder_id FROM photo_listing_jobs j
           JOIN image_drive_folders f ON f.id = j.folder_id
           LEFT JOIN photo_folder_stickers c ON c.folder_id = j.folder_id
          WHERE j.status = 'held' AND j.added_at >= $2 AND j.ready_at <= now()
            AND coalesce(c.attempts, 0) < $3
            AND (c.claimed_at IS NULL OR c.claimed_at < now() - make_interval(mins => $4))
            AND ${HAS_UNREAD_PHOTOS}
          ORDER BY j.added_at DESC
          LIMIT $1
       )
       INSERT INTO photo_folder_stickers AS s (folder_id, claimed_at, attempts)
       SELECT folder_id, now(), 1 FROM due
       ON CONFLICT (folder_id) DO UPDATE
          SET claimed_at = now(), attempts = s.attempts + 1, updated_at = now()
       RETURNING folder_id`,
        [limit, READ_SINCE, MAX_ATTEMPTS, CLAIM_MINUTES],
      );
    });
    if (!claimed.length) return { folders: [] };
    const rows = await this.db.query<
      Array<{
        id: string;
        job_id: string;
        name: string;
        photos: Array<{
          id: string;
          filename: string;
          addedAt: string;
          key: string;
        }>;
      }>
    >(
      `SELECT f.id, f.name,
              (SELECT j.id FROM photo_listing_jobs j WHERE j.folder_id = f.id) AS job_id,
              (SELECT coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'filename', p.filename, 'key', p.s3_key, 'addedAt', p.created_at)
                                         ORDER BY p.created_at, p.filename), '[]')
                 FROM (SELECT a.* ${UNREAD_PHOTOS}) p) AS photos
         FROM image_drive_folders f WHERE f.id = ANY($1)`,
      [claimed.map((c) => c.folder_id)],
    );
    return {
      folders: rows.map(({ id, job_id, name, photos }) => ({
        id,
        jobId: job_id,
        folderName: name,
        photos: photos.map((p) => ({
          id: p.id,
          filename: p.filename,
          addedAt: p.addedAt,
          path: `/api/storage/serve/${p.key.split('/').map(encodeURIComponent).join('/')}`,
        })),
      })),
    };
  }

  /** What the photos showed. Read photos are not handed out again, found or not. */
  async save(folderId: string, photoIds: string[], skus: string[]) {
    const found = [
      ...new Set(skus.map(cleanSku).filter((s): s is string => Boolean(s))),
    ];
    await this.db.query(
      `UPDATE photo_folder_stickers s
          SET skus = ARRAY(SELECT DISTINCT unnest(s.skus || $3::text[]) ORDER BY 1),
              read_through = greatest(s.read_through,
                (SELECT max(a.created_at) FROM image_drive_assets a
                  WHERE a.folder_id = $1 AND a.id = ANY($2))),
              read_ids = ARRAY(SELECT DISTINCT unnest(s.read_ids || $2::uuid[])),
              claimed_at = NULL, attempts = 0, updated_at = now()
        WHERE s.folder_id = $1`,
      [folderId, photoIds, found],
    );
    return { skus: found };
  }

  /** The PC could not go on (signed out, plan limit): does not count as a try. */
  async release(folderId: string): Promise<void> {
    await this.db.query(
      `UPDATE photo_folder_stickers
          SET claimed_at = NULL, attempts = greatest(attempts - 1, 0), updated_at = now()
        WHERE folder_id = $1`,
      [folderId],
    );
  }

  // ─── The server's own reading (photo-drafts.service.ts) ──────

  /** The next folders to read or look up, last asked for first. `lookups`: eBay can be asked now. */
  async claimWork(limit: number, lookups: boolean): Promise<FolderWork[]> {
    const claimed = await this.db.transaction(async (m) => {
      await m.query(
        `SELECT pg_advisory_xact_lock(hashtext('photo-folder-stickers'))`,
      );
      const [rows] = await m.query<[Array<{ folder_id: string }>, number]>(
        `WITH due AS (
           SELECT c.folder_id AS id FROM photo_folder_stickers c
             JOIN image_drive_folders f ON f.id = c.folder_id
            WHERE c.attempts < $2
              AND (c.claimed_at IS NULL OR c.claimed_at < now() - make_interval(mins => $3))
              AND (c.error IS NULL OR c.updated_at < now() - make_interval(mins => $5))
              AND (cardinality(c.wanted) > 0 OR ($4::boolean AND ${UNDRAFTED}))
            ORDER BY c.wanted_at DESC NULLS LAST
            LIMIT $1)
         UPDATE photo_folder_stickers s
            SET claimed_at = now(), attempts = s.attempts + 1, updated_at = now()
           FROM due WHERE s.folder_id = due.id
         RETURNING s.folder_id`,
        [limit, MAX_ATTEMPTS, CLAIM_MINUTES, lookups, RETRY_MINUTES],
      );
      return rows;
    });
    if (!claimed.length) return [];
    return this.db.query<FolderWork[]>(
      `SELECT f.id, f.name, coalesce(nullif(f.linked_part_number, ''), f.name) AS "partNumber",
              s.facts, s.drafts,
              (SELECT max(a.created_at) FROM image_drive_assets a
                WHERE a.folder_id = f.id AND a.id = ANY(s.read_ids)) AS "readUntil",
              (SELECT coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'filename', p.filename,
                                'key', p.s3_key, 'addedAt', p.created_at, 'day', p.photo_day)
                                ORDER BY p.created_at, p.filename), '[]')
                 FROM (SELECT a.*, ${DAY_OF('a')}::text AS photo_day ${UNREAD_PHOTOS} AND a.id = ANY(s.wanted)) p) AS photos
         FROM image_drive_folders f JOIN photo_folder_stickers s ON s.folder_id = f.id
        WHERE f.id = ANY($1)`,
      [claimed.map((c) => c.folder_id)],
    );
  }

  /** All facts of the folder after a look at its new photos; the lookup is due again. */
  async saveFacts(folderId: string, photoIds: string[], facts: PhotoFacts[]) {
    const skus = facts.map((f) => f.sku).filter((s): s is string => Boolean(s));
    await this.db.query(
      `UPDATE photo_folder_stickers s
          SET facts = $3::jsonb, drafted_at = NULL,
              skus = ARRAY(SELECT DISTINCT unnest(s.skus || $4::text[]) ORDER BY 1),
              read_ids = ARRAY(SELECT DISTINCT unnest(s.read_ids || $2::uuid[])),
              error = NULL, updated_at = now()
        WHERE s.folder_id = $1`,
      [
        folderId,
        photoIds,
        JSON.stringify(facts),
        skus,
      ],
    );
    // The reading is saved and paid for; a problem here must not repeat it.
    await this.stickerPhotos
      .fillMissing(skus)
      .catch((err: Error) => this.logger.error(`Photos by sticker SKU: ${err.message}`));
  }

  /**
   * The finished rows; null when the eBay lookup has to wait for tomorrow. The
   * folder leaves the queue, except for photos asked for in the meantime: only
   * photos claimWork() would hand out may stay, or it is claimed without end.
   */
  async finish(folderId: string, drafts: SheetDraft[] | null): Promise<void> {
    await this.db.query(
      `UPDATE photo_folder_stickers s
          -- No rows means no facts: what is on record stays.
          SET drafts = coalesce(nullif($2::jsonb, '[]'::jsonb), s.drafts),
              -- saveFacts() made the lookup due; a row without new facts needs none.
              drafted_at = CASE WHEN $2::jsonb IS NULL THEN s.drafted_at ELSE now() END,
              wanted = ARRAY(SELECT a.id ${UNREAD_PHOTOS} AND a.id = ANY(s.wanted)),
              claimed_at = NULL, attempts = 0, error = NULL, updated_at = now()
         FROM image_drive_folders f
        WHERE s.folder_id = $1 AND f.id = s.folder_id`,
      [folderId, drafts && JSON.stringify(drafts)],
    );
  }

  /** `counted` false: not this folder's fault (no credit, eBay down). */
  async failed(folderId: string, error: string, counted: boolean): Promise<void> {
    await this.db.query(
      `UPDATE photo_folder_stickers
          SET claimed_at = NULL, error = CASE WHEN $3::boolean THEN $2 END,
              attempts = CASE WHEN $3::boolean THEN attempts ELSE greatest(attempts - 1, 0) END,
              updated_at = now()
        WHERE folder_id = $1`,
      [folderId, error.slice(0, 500), counted],
    );
  }

  /** Work a restart interrupted; only the server reads, so nobody else holds it. */
  async dropClaims(): Promise<void> {
    await this.db.query(
      `UPDATE photo_folder_stickers SET claimed_at = NULL, attempts = greatest(attempts - 1, 0)
        WHERE claimed_at IS NOT NULL`,
    );
  }

  /** Has the photos of these days read, before others; failed folders try again. */
  async want(filter: SheetFilter): Promise<void> {
    await this.db.query(
      `INSERT INTO photo_folder_stickers AS s (folder_id, wanted_at, wanted)
       SELECT f.id, now(), ARRAY(SELECT a.id ${UNREAD_PHOTOS} AND ${IN_DAYS})
         FROM image_drive_folders f
        WHERE ${FOLDER_SHOWN} AND (${UNREAD_IN_DAYS} OR ${UNDRAFTED})
       ON CONFLICT (folder_id) DO UPDATE
          SET wanted_at = now(), error = NULL,
              wanted = ARRAY(SELECT DISTINCT unnest(s.wanted || EXCLUDED.wanted)),
              attempts = CASE WHEN s.claimed_at IS NULL THEN 0 ELSE s.attempts END`,
      shownParams(filter),
    );
  }

  /** How far the folders of a sheet are. */
  async progress(filter: SheetFilter) {
    const [row] = await this.db.query<
      Array<{ folders: number; toRead: number; toLookUp: number; failed: number }>
    >(
      `SELECT count(*)::int AS folders,
              (count(*) FILTER (WHERE unread AND NOT gone))::int AS "toRead",
              (count(*) FILTER (WHERE NOT unread AND undrafted AND NOT gone))::int AS "toLookUp",
              (count(*) FILTER (WHERE (unread OR undrafted) AND gone))::int AS failed
         FROM (SELECT ${UNREAD_IN_DAYS} AS unread, ${UNDRAFTED} AS undrafted,
                      coalesce((SELECT c.attempts >= ${MAX_ATTEMPTS} AND c.claimed_at IS NULL
                                  FROM photo_folder_stickers c WHERE c.folder_id = f.id), false) AS gone
                 FROM image_drive_folders f
                WHERE ${FOLDER_SHOWN}) x`,
      shownParams(filter),
    );
    return row;
  }

  /** What a download said about each row, to tell later which cells a person changed. */
  async issued(rows: Array<{ folderId: string; key: string; cells: Record<string, string> }>) {
    if (!rows.length) return;
    await this.db.query(
      `INSERT INTO photo_folder_stickers AS s (folder_id, issued, exported)
       SELECT r."folderId", jsonb_object_agg(r.key, r.cells), jsonb_object_agg(r.key, now())
         FROM jsonb_to_recordset($1::jsonb) AS r("folderId" uuid, key text, cells jsonb)
        GROUP BY 1
       ON CONFLICT (folder_id) DO UPDATE
          SET issued = s.issued || EXCLUDED.issued, exported = s.exported || EXCLUDED.exported`,
      [JSON.stringify(rows)],
    );
  }

  /** Which of these SKUs are in use: on a clear sticker, or in the catalogue. */
  async usedSkus(skus: string[]): Promise<UsedSku[]> {
    if (!skus.length) return [];
    return this.db.query<UsedSku[]>(
      `SELECT * FROM (
         SELECT n.sku,
                ARRAY(SELECT s.folder_id FROM photo_folder_stickers s WHERE n.sku = ANY(s.skus)) AS "folderIds",
                ARRAY(SELECT x FROM catalog_products p, unnest(ARRAY[p.mpn, p.oem_part_number]) x
                       WHERE p.sku = n.sku AND x <> '') AS numbers,
                EXISTS (SELECT 1 FROM catalog_products p WHERE p.sku = n.sku) AS listed
           FROM (SELECT DISTINCT unnest($1::text[]) AS sku) n) u
        WHERE u.listed OR cardinality(u."folderIds") > 0`,
      [skus],
    );
  }

  /** When these SKUs were last in a sheet, and what the uploaded one said. */
  async lastUsed(skus: string[]): Promise<Map<string, LastUsed>> {
    const rows = await this.db.query<Array<LastUsed & { sku: string }>>(
      `SELECT n.sku, e.at AS exported, u.at AS uploaded, u.data -> 'cells' AS cells,
              u.data -> 'empty' AS empty
         FROM unnest($1::text[]) n(sku)
         LEFT JOIN (SELECT x.key, max(x.value::timestamptz) AS at
                      FROM photo_folder_stickers s, jsonb_each_text(s.exported) x
                     WHERE s.exported <> '{}' AND x.key = ANY($1) GROUP BY 1) e ON e.key = n.sku
         LEFT JOIN (SELECT DISTINCT ON (sku) sku, created_at AS at, data FROM photo_sheet_rows
                     WHERE sku = ANY($1) ORDER BY sku, created_at DESC) u ON u.sku = n.sku
        WHERE e.at IS NOT NULL OR u.at IS NOT NULL`,
      [skus],
    );
    return new Map(rows.map(({ sku, ...used }) => [sku, used]));
  }
}
