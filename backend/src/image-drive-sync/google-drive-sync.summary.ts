import { BadRequestException } from '@nestjs/common';
import { IsISO8601, IsOptional, IsString, MaxLength } from 'class-validator';
import { PHOTO_DATE } from '../storage/entities/image-drive-asset.entity.js';

/** The times to sum up: `from` included, `to` excluded. */
export class SyncSummaryQueryDto {
  @IsISO8601()
  from!: string;

  @IsISO8601()
  to!: string;

  /** IANA time zone the days are counted in, the viewer's own. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  tz?: string;
}

export interface SyncSummaryRange {
  from: Date;
  to: Date;
  tz: string;
}

export interface SyncDayRow {
  day: string;
  shift: string | null;
  photos: number;
  parts: number;
}

export interface GoogleDriveSyncSummary {
  photos: number;
  /** Part folders that got at least one photo. */
  parts: number;
  inCatalogue: number;
  notInCatalogue: number;
  /** Folders with a unit that is in no uploaded sheet and not in the catalogue. */
  waitingForSheet: number;
  byDay: SyncDayRow[];
  folderIds: string[];
}

export function summaryRange(query: SyncSummaryQueryDto): SyncSummaryRange {
  const from = new Date(query.from);
  const to = new Date(query.to);
  if (!(from < to)) {
    throw new BadRequestException('"from" must be before "to"');
  }
  const tz = query.tz || 'UTC';
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
  } catch {
    throw new BadRequestException(`Unknown time zone "${tz}"`);
  }
  return { from, to, tz };
}

/**
 * Photos uploaded in the range, to Google Drive or by hand; `$1` from, `$2` to.
 * Not the time they were copied: the first sync copied months of photos on
 * 2026-12-21.
 */
const ADDED = `
  SELECT ${PHOTO_DATE} AS uploaded, a.id, a.folder_id,
         (SELECT min(s.drive_path) FROM google_drive_sync_files s WHERE s.asset_id = a.id) AS drive_path
    FROM image_drive_assets a
   WHERE a.deleted_at IS NULL AND ${PHOTO_DATE} >= $1 AND ${PHOTO_DATE} < $2`;

/**
 * The Drive folder the photo came in under: the shift folder, or whoever's
 * folder holds the day folder (`ADIL/30 DEC 2026/...`). The synced root when
 * only a day or part folder is above it; null for a photo uploaded by hand.
 */
const PARENT_FOLDER = `
  CASE WHEN split_part(drive_path, '/', 2) ~* '^ *[0-9]{1,2}[ ._-]+(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)'
         OR split_part(drive_path, '/', 4) = ''
       THEN split_part(drive_path, '/', 1)
       ELSE split_part(drive_path, '/', 2)
  END`;

/**
 * One row per day and studio shift (`$3` is the time zone), and one with
 * `day` null holding the totals: a part photographed on two days counts once.
 */
export const SUMMARY_BY_DAY_SQL = `
  WITH added AS (${ADDED}), rows AS (
    SELECT to_char(uploaded AT TIME ZONE $3, 'YYYY-MM-DD') AS day,
           ${PARENT_FOLDER} AS shift,
           folder_id
      FROM added
  )
  SELECT day, shift, count(*)::int AS photos, count(DISTINCT folder_id)::int AS parts
    FROM rows
   GROUP BY GROUPING SETS ((day, shift), ())
   ORDER BY day DESC NULLS FIRST, shift`;

/** Letters and digits only; studio folders often have O for 0 and I for 1. */
const numberKey = (sql: string) =>
  `translate(lower(regexp_replace(${sql}, '[^A-Za-z0-9]', '', 'g')), 'oi', '01')`;

/**
 * The folders behind those photos. In the catalogue: by part number, or by the
 * SKU read from a sticker, as the number in the catalogue can be a corrected
 * one. A folder on hold stops waiting when every unit is in the catalogue, also
 * when that was done without uploading a sheet, and no day of its photos is
 * unread. Single unread photos do not count: they are extra shots of a unit.
 */
export const SUMMARY_FOLDERS_SQL = `
  WITH added AS (${ADDED}), folders AS (
    SELECT f.id,
           ${numberKey('coalesce(f.linked_part_number, f.name)')} AS key
      FROM image_drive_folders f
     WHERE f.id IN (SELECT folder_id FROM added)
  ), listed AS (
    SELECT DISTINCT ${numberKey('p.mpn')} AS key
      FROM catalog_products p
     WHERE p.mpn IS NOT NULL
  ), units AS (
    SELECT s.folder_id, count(p.id) > 0 AS any_listed, count(p.id) = count(*) AS all_listed
      FROM photo_folder_stickers s
     CROSS JOIN LATERAL jsonb_array_elements(s.facts) AS fact
      LEFT JOIN catalog_products p ON p.sku = fact ->> 'sku'
     WHERE s.folder_id IN (SELECT id FROM folders)
     GROUP BY s.folder_id
  ), unread AS (
    SELECT a.folder_id
      FROM added a
      JOIN photo_folder_stickers s ON s.folder_id = a.folder_id
     GROUP BY a.folder_id, (a.uploaded AT TIME ZONE 'Asia/Karachi')::date
    HAVING bool_and(a.id <> ALL (s.read_ids))
  )
  SELECT fo.id, (l.key IS NOT NULL OR coalesce(u.any_listed, false)) AS "inCatalogue",
         coalesce(j.status = 'held', false)
           AND NOT (coalesce(u.all_listed, false) AND n.folder_id IS NULL) AS "waitingForSheet"
    FROM folders fo
    LEFT JOIN listed l ON l.key = fo.key
    LEFT JOIN units u ON u.folder_id = fo.id
    LEFT JOIN unread n ON n.folder_id = fo.id
    LEFT JOIN photo_listing_jobs j ON j.folder_id = fo.id`;
