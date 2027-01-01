import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { skuKey } from '../common/sku.util.js';
import {
  anySamePart,
  partKey,
} from '../photo-listings/photo-listings.rules.js';

/** One item as its photos showed it, whatever its folder is called. */
export interface StickerReading {
  sku: string;
  folderId: string;
  /** Numbers on the sticker and on the part. */
  numbers: string[];
  /** Photos of this item, best first. */
  urls: string[];
}

export interface PhotosWanted {
  sku: string;
  /** The part numbers the listing has. */
  numbers: Array<string | null | undefined>;
}

/** As many as a listing holds (PIPELINE_IMAGE_URL_LIMIT). */
const MOST = 24;

/**
 * The photos of a SKU, from what its stickers said. A sticker can be misread
 * and a SKU can be on two parts, so a part number has to agree as well. Without
 * a number to compare, the SKU must have been seen in one folder only.
 */
export function photosOfSku(
  wanted: PhotosWanted,
  readings: StickerReading[],
): string[] {
  const mine = readings.filter(
    (r) => skuKey(r.sku) === skuKey(wanted.sku) && r.urls.length > 0,
  );
  const has = (numbers: PhotosWanted['numbers']) =>
    numbers.some((n) => partKey(n));
  const agreed = mine.filter((r) => anySamePart(r.numbers, wanted.numbers));
  const used = agreed.length
    ? agreed
    : mine.some((r) => has(r.numbers) && has(wanted.numbers)) ||
        new Set(mine.map((r) => r.folderId)).size > 1
      ? []
      : mine;
  return [...new Set(used.flatMap((r) => r.urls))].slice(0, MOST);
}

/**
 * Finds the photos of a pipeline row by the SKU on the sticker in the photo,
 * for folders whose name is not the part number of the row (a typing mistake,
 * a mould number).
 */
@Injectable()
export class StickerPhotosService {
  private readonly logger = new Logger(StickerPhotosService.name);

  constructor(@InjectDataSource() private readonly db: DataSource) {}

  /** Photos by SKU (`skuKey`); a SKU without certain photos is left out. */
  async find(wanted: PhotosWanted[]): Promise<Map<string, string[]>> {
    const skus = [...new Set(wanted.map((w) => skuKey(w.sku)).filter(Boolean))];
    const found = new Map<string, string[]>();
    if (!skus.length) return found;
    const readings = await this.db.query<StickerReading[]>(
      `WITH seen AS (
         SELECT x ->> 'sku' AS sku, s.folder_id, x -> 'photoIds' AS photos,
                jsonb_build_array(x -> 'stickerNumber', x -> 'markedNumber')
                  || coalesce(x -> 'otherNumbers', '[]') AS numbers
           FROM photo_folder_stickers s, jsonb_array_elements(s.facts) x
          WHERE s.skus && $1::text[] AND upper(x ->> 'sku') = ANY($1)
         UNION ALL
         SELECT i.sku, j.folder_id, i.data #> '{item,photoIds}',
                jsonb_build_array(i.data #> '{item,partNumber}')
                  || coalesce(i.data #> '{item,otherPartNumbers}', '[]')
           FROM photo_listing_items i JOIN photo_listing_jobs j ON j.id = i.job_id
          WHERE i.sku = ANY($1) AND i.data #>> '{item,skuSource}' IN ('code', 'sticker')
       )
       SELECT sku, folder_id AS "folderId",
              ARRAY(SELECT n FROM jsonb_array_elements_text(numbers) n WHERE n <> '') AS numbers,
              ARRAY(SELECT a.cdn_url FROM jsonb_array_elements_text(coalesce(photos, '[]')) WITH ORDINALITY p(id, at)
                      JOIN image_drive_assets a ON a.id = p.id::uuid
                     WHERE a.folder_id = seen.folder_id AND a.deleted_at IS NULL ORDER BY p.at) AS urls
         FROM seen`,
      [skus],
    );
    for (const one of wanted) {
      const urls = photosOfSku(one, readings);
      if (urls.length) found.set(skuKey(one.sku), urls);
    }
    return found;
  }

  /**
   * Stickers are often read after the pipeline ran. Its rows that still have no
   * photo get them now, in the listing and the catalogue. A listing on eBay, and
   * a row of an Image Drive sheet (its photos were chosen there), stay as they are.
   */
  async fillMissing(skus: string[]): Promise<number> {
    const keys = [...new Set(skus.map(skuKey).filter(Boolean))];
    if (!keys.length) return 0;
    const rows = await this.db.query<
      Array<{
        id: string;
        jobId: string;
        sku: string;
        numbers: Array<string | null>;
      }>
    >(
      `SELECT l.id, l.pipeline_job_id AS "jobId", l."customLabelSku" AS sku,
              ARRAY[l."cManufacturerPartNumber", l."cOeOemPartNumber"]::text[] AS numbers
         FROM listing_records l
        WHERE lower(l."customLabelSku") = ANY($1) AND l.pipeline_job_id IS NOT NULL
          AND l."deletedAt" IS NULL AND l."ebayListingId" IS NULL
          AND coalesce(l."itemPhotoUrl", '') !~* 'https?://'
          AND NOT EXISTS (SELECT 1 FROM photo_sheet_rows r
                WHERE r.pipeline_job_id = l.pipeline_job_id AND r.data ->> 'folder' <> ''
                  AND upper(coalesce(r.sku, r.data -> 'cells' ->> 'SKU')) = upper(l."customLabelSku"))`,
      [keys.map((k) => k.toLowerCase())],
    );
    let filled = 0;
    for (const row of rows) {
      const urls = (await this.find([row])).get(skuKey(row.sku));
      if (urls && (await this.attach(row, urls))) filled++;
    }
    if (filled)
      this.logger.log(
        `${filled} pipeline listing(s) got photos by their sticker SKU`,
      );
    return filled;
  }

  /** False when the listing got photos, or went live, in the meantime. */
  private attach(
    row: { id: string; jobId: string; sku: string },
    urls: string[],
  ) {
    return this.db.transaction(async (m) => {
      const [, changed] = await m.query<[unknown, number]>(
        `UPDATE listing_records SET "itemPhotoUrl" = $2, "updatedAt" = now()
          WHERE id = $1 AND "deletedAt" IS NULL AND "ebayListingId" IS NULL
            AND coalesce("itemPhotoUrl", '') !~* 'https?://'`,
        [row.id, urls.join('|')],
      );
      if (!changed) return false;
      await m.query(
        `UPDATE catalog_products SET image_urls = $3, "updatedAt" = now()
          WHERE pipeline_job_id = $1 AND sku = $2 AND coalesce(array_to_string(image_urls, '|'), '') !~* 'https?://'`,
        [row.jobId, row.sku, urls],
      );
      // The pipeline page shows this count; it would go on naming the part.
      await m.query(
        `UPDATE pipeline_jobs j
            SET stage_details = jsonb_set(j.stage_details, '{imageDrive,imageCoverage}', c.old || jsonb_build_object(
                  'listingsWithImages', (c.old ->> 'listingsWithImages')::int + 1,
                  'listingsMissingImages', greatest((c.old ->> 'listingsMissingImages')::int - 1, 0),
                  'missingParts', (SELECT coalesce(jsonb_agg(p), '[]') FROM jsonb_array_elements(c.old -> 'missingParts') p
                                    WHERE upper(p ->> 'sku') IS DISTINCT FROM upper($2::text))))
           FROM (SELECT id, stage_details #> '{imageDrive,imageCoverage}' AS old FROM pipeline_jobs WHERE id = $1) c
          WHERE j.id = c.id AND jsonb_typeof(c.old -> 'missingParts') = 'array'`,
        [row.jobId, row.sku],
      );
      return true;
    });
  }
}
