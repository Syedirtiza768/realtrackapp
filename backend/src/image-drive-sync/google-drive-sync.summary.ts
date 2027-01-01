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
  /** Folders no uploaded sheet has named yet. */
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
  SELECT ${PHOTO_DATE} AS uploaded, a.folder_id,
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

/** The folders behind those photos, matched to the catalogue by part number. */
export const SUMMARY_FOLDERS_SQL = `
  WITH added AS (${ADDED}), folders AS (
    SELECT f.id,
           lower(regexp_replace(coalesce(f.linked_part_number, f.name), '[^A-Za-z0-9]', '', 'g')) AS key
      FROM image_drive_folders f
     WHERE f.id IN (SELECT folder_id FROM added)
  ), listed AS (
    SELECT DISTINCT lower(regexp_replace(p.mpn, '[^A-Za-z0-9]', '', 'g')) AS key
      FROM catalog_products p
     WHERE p.mpn IS NOT NULL
  )
  SELECT fo.id, (l.key IS NOT NULL) AS "inCatalogue",
         coalesce(j.status = 'held', false) AS "waitingForSheet"
    FROM folders fo
    LEFT JOIN listed l ON l.key = fo.key
    LEFT JOIN photo_listing_jobs j ON j.folder_id = fo.id`;
