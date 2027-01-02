import { PHOTO_DATE } from '../../storage/entities/image-drive-asset.entity.js';

/**
 * Listings photographed in the studio in a time range, for a query that names
 * the listing `r`. It is the day Image Drive shows (`PHOTO_DATE`), so the same
 * dates mean the same photos on both pages.
 *
 * A photo belongs to the SKU on the sticker it was read with. Part numbers are
 * not used: one number covers many units photographed on different days. A unit
 * whose photos nobody told apart counts with its whole folder.
 */
export function studioDayFilter(
  from: string | undefined,
  to: string | undefined,
): { sql: string; params: Record<string, string> } | null {
  const range: string[] = [];
  const params: Record<string, string> = {};
  if (from) {
    range.push(`${PHOTO_DATE} >= :studioFrom::timestamptz`);
    params.studioFrom = from;
  }
  if (to) {
    range.push(`${PHOTO_DATE} < :studioTo::timestamptz`);
    params.studioTo = to;
  }
  if (!range.length) return null;
  const sql = `r."customLabelSku" IN (
    WITH photos AS MATERIALIZED (
      SELECT a.id::text AS id, a.folder_id FROM image_drive_assets a
       WHERE a.deleted_at IS NULL AND ${range.join(' AND ')}
    ), units AS (
      SELECT s.folder_id, fact ->> 'sku' AS sku, fact -> 'photoIds' AS photo_ids
        FROM photo_folder_stickers s CROSS JOIN LATERAL jsonb_array_elements(s.facts) AS fact
       UNION ALL
      SELECT j.folder_id, i.sku, i.data #> '{item,photoIds}'
        FROM photo_listing_items i JOIN photo_listing_jobs j ON j.id = i.job_id
    )
    SELECT u.sku FROM units u
     WHERE u.sku IS NOT NULL AND EXISTS (
       SELECT 1 FROM photos p WHERE p.folder_id = u.folder_id
          AND (coalesce(jsonb_array_length(u.photo_ids), 0) = 0 OR u.photo_ids ? p.id)))`;
  return { sql, params };
}
