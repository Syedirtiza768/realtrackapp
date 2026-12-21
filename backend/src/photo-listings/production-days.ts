/**
 * The studio sorts its Google Drive by shift and day
 * (`STUDIO IMAGES/MORNING SHIFT/14 DEC 2026/<part number>/...`). An item's
 * production days are the day folders of its own photos, or of the whole part
 * folder when nobody told its photos apart. The upload date is not used: photos
 * are uploaded up to three weeks later.
 *
 * A part folder can hold several units photographed on different days. Of an
 * older listing only the sticker was read, so it gets the latest day before it
 * entered the catalogue (usually 1 to 8 days before). Items are `i`; the
 * statement ends where a WHERE may follow.
 */
export const SET_PRODUCTION_DAYS = `
  UPDATE photo_listing_items i SET production_days = (
    SELECT CASE WHEN i.outcome = 'existing' THEN coalesce(
             (SELECT ARRAY[max(d)] FROM unnest(found.days) AS d
                JOIN catalog_products p ON p.id = i.catalog_product_id
               WHERE d <= p."createdAt"::date HAVING max(d) IS NOT NULL),
             found.days) ELSE found.days END
      FROM (SELECT array_agg(DISTINCT to_date(day.part[1] || ' ' || day.part[2] || ' ' || day.part[3], 'DD Mon YYYY')) AS days
              FROM photo_listing_jobs j
              JOIN image_drive_assets a ON a.folder_id = j.folder_id
              JOIN google_drive_sync_files g ON g.asset_id = a.id
             CROSS JOIN LATERAL regexp_match(g.drive_path,
               '/(\\d{1,2}) (JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]* (\\d{4})/', 'i') AS day(part)
             WHERE j.id = i.job_id AND day.part IS NOT NULL
               AND (coalesce(jsonb_array_length(i.data #> '{item,photoIds}'), 0) = 0
                    OR i.data #> '{item,photoIds}' ? a.id::text)) AS found)`;
