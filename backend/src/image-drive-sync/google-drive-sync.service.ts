import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import type Redis from 'ioredis';
import { Repository } from 'typeorm';
import { APP_REDIS } from '../common/redis/app-redis.constants.js';
import { SchedulerLeaderService } from '../common/scheduler/scheduler-leader.service.js';
import {
  ImageDriveService,
  type DriveFolderEntry,
} from '../storage/image-drive.service.js';
import { IMAGE_UPLOAD_MAX_FILE_BYTES } from '../storage/upload-limits.js';
import {
  GoogleDriveSyncFile,
  type GoogleDriveSyncFileStatus,
} from './entities/google-drive-sync-file.entity.js';
import { applyRenames } from './google-drive-sync.apply-renames.js';
import { planRenames, type SyncRecord } from './google-drive-sync.renames.js';
import {
  folderDay,
  folderPaths,
  planSync,
  type PlannedPhoto,
} from './google-drive-sync.plan.js';
import {
  SUMMARY_BY_DAY_SQL,
  SUMMARY_FOLDERS_SQL,
  type GoogleDriveSyncSummary,
  type SyncDayRow,
  type SyncSummaryRange,
} from './google-drive-sync.summary.js';
import {
  DRIVE_FOLDER_MIME,
  GoogleDriveClient,
  GoogleDriveError,
  type DriveItem,
} from './google-drive.client.js';

const LOCK = 'google-drive-image-sync';
/** Longer than a run can take: the time budget plus one photo's retries. */
const LOCK_TTL_SECONDS = 15 * 60;
/** A run stops taking new photos after this; the next one carries on. */
const RUN_BUDGET_MS = 8 * 60_000;
const STATE_KEY = 'image-drive:google-sync:last-run';
/** A "running" state older than this is from a process that was stopped. */
const STALE_RUN_MS = 5 * 60_000;
const MAX_ATTEMPTS = 5;
/** This many failures in a row means Drive or S3 is down, not a bad photo. */
const MAX_CONSECUTIVE_FAILURES = 5;
const VARIANT_PRIORITY = 10;
/**
 * Listing the whole folder takes minutes (54,000 photos on 2026-12-21), so most
 * runs ask only for recent uploads. A full look once a day also finds photos
 * that were moved or whose folder was renamed.
 */
const FULL_LIST_KEY = 'image-drive:google-sync:full-list-at';
const FULL_LIST_EVERY_MS = 24 * 3_600_000;
const RECENT_MS = 2 * 24 * 3_600_000;
/** Photos per statement when upload dates are saved. */
const DATE_BATCH = 5000;
/**
 * `$1` Google file ids, `$2` their upload times, `$3` the days of their day
 * folders. The same photo can be in Google Drive twice; its first upload counts,
 * whichever is listed first. A photo moved to another day folder follows it.
 */
export const SAVE_UPLOAD_DATES_SQL = `
  UPDATE image_drive_assets a SET google_uploaded_at = d.uploaded, google_day = d.day
    FROM (SELECT DISTINCT ON (s.asset_id) s.asset_id, l.uploaded, l.day
            FROM unnest($1::text[], $2::timestamptz[], $3::date[]) AS l(id, uploaded, day)
            JOIN google_drive_sync_files s ON s.google_file_id = l.id
           WHERE s.asset_id IS NOT NULL
           ORDER BY s.asset_id, l.uploaded, l.day) d
   WHERE a.id = d.asset_id
     AND (a.google_uploaded_at IS NULL OR a.google_uploaded_at > d.uploaded
          OR (a.google_uploaded_at = d.uploaded AND a.google_day IS DISTINCT FROM d.day))`;

export interface GoogleDriveSyncRun {
  trigger: 'schedule' | 'manual';
  status: 'running' | 'done' | 'failed';
  startedAt: string;
  updatedAt: string;
  imported: number;
  existing: number;
  skipped: number;
  failed: number;
  /** Photos left for the next run because the time budget ran out. */
  remaining: number;
  settling: number;
  loose: number;
  /** Photos given the part number their Drive folder was renamed to. */
  renamed?: number;
  /** Why renames were not applied, if they were not. */
  renameWarning?: string | null;
  error: string | null;
}

/** A catalogue record still under a number its Drive folder no longer has. */
export interface StaleCatalogueRecord {
  sku: string;
  oldNumber: string;
  newNumber: string;
}

export interface GoogleDriveSyncStatus {
  configured: boolean;
  folderUrl: string | null;
  accountEmail: string | null;
  setupError: string | null;
  running: boolean;
  lastRun: GoogleDriveSyncRun | null;
  totals: Record<GoogleDriveSyncFileStatus, number>;
  staleCatalogue: StaleCatalogueRecord[];
}

/**
 * Copies part photos from a Google Drive folder into Image Drive every ten
 * minutes. One way and add-only: nothing is changed in Google Drive, and
 * deleting or moving a photo there does not touch Image Drive.
 * See docs/architecture/IMAGE_DRIVE_GOOGLE_SYNC.md.
 */
@Injectable()
export class GoogleDriveSyncService {
  private readonly logger = new Logger(GoogleDriveSyncService.name);

  constructor(
    @InjectRepository(GoogleDriveSyncFile)
    private readonly files: Repository<GoogleDriveSyncFile>,
    @Inject(APP_REDIS) private readonly redis: Redis,
    private readonly config: ConfigService,
    private readonly drive: GoogleDriveClient,
    private readonly imageDrive: ImageDriveService,
    private readonly leader: SchedulerLeaderService,
  ) {}

  private rootId(): string {
    return this.config.get<string>('GOOGLE_DRIVE_SYNC_FOLDER_ID', '').trim();
  }

  private setup(): {
    configured: boolean;
    email: string | null;
    error: string | null;
  } {
    try {
      const email = this.drive.accountEmail();
      return {
        configured: Boolean(email && this.rootId()),
        email,
        error: null,
      };
    } catch (err) {
      return { configured: false, email: null, error: (err as Error).message };
    }
  }

  @Cron('*/10 * * * *', { name: LOCK })
  async scheduled(): Promise<void> {
    if (this.setup().configured) await this.run('schedule');
  }

  /** Start a run now. False when one is already going or the sync is off. */
  async startNow(): Promise<{ started: boolean }> {
    if (!this.setup().configured || (await this.status()).running) {
      return { started: false };
    }
    void this.run('manual');
    return { started: true };
  }

  async status(): Promise<GoogleDriveSyncStatus> {
    const setup = this.setup();
    const totals = { imported: 0, existing: 0, skipped: 0, failed: 0 };
    const rows = await this.files.query<
      Array<{ status: GoogleDriveSyncFileStatus; n: number }>
    >(
      `SELECT status, COUNT(*)::int AS n FROM google_drive_sync_files GROUP BY status`,
    );
    for (const row of rows) totals[row.status] = row.n;

    const raw = await this.redis.get(STATE_KEY);
    const lastRun = raw ? (JSON.parse(raw) as GoogleDriveSyncRun) : null;
    return {
      configured: setup.configured,
      folderUrl: this.rootId()
        ? `https://drive.google.com/drive/folders/${this.rootId()}`
        : null,
      accountEmail: setup.email,
      setupError: setup.error,
      running:
        lastRun?.status === 'running' &&
        Date.now() - Date.parse(lastRun.updatedAt) < STALE_RUN_MS,
      lastRun,
      totals,
      staleCatalogue: await this.staleCatalogue(),
    };
  }

  /** From renames of the last 30 days; a record drops out once corrected. */
  private staleCatalogue(): Promise<StaleCatalogueRecord[]> {
    return this.files.query<StaleCatalogueRecord[]>(
      `SELECT DISTINCT c.sku, r.old_name AS "oldNumber", r.new_name AS "newNumber"
         FROM image_drive_sync_renames r
         CROSS JOIN LATERAL unnest(r.stale_skus) AS s(sku)
         JOIN catalog_products c ON c.sku = s.sku AND c.mpn_normalized = lower(r.old_name)
        WHERE r.created_at > now() - interval '30 days'
        ORDER BY c.sku LIMIT 20`,
    );
  }

  /** What the sync copied between two times, by day and shift. */
  async summary({
    from,
    to,
    tz,
  }: SyncSummaryRange): Promise<GoogleDriveSyncSummary> {
    const rows = await this.files.query<SyncDayRow[]>(SUMMARY_BY_DAY_SQL, [
      from,
      to,
      tz,
    ]);
    const folders = await this.files.query<
      Array<{ id: string; inCatalogue: boolean; waitingForSheet: boolean }>
    >(SUMMARY_FOLDERS_SQL, [from, to]);
    const total = rows.find((row) => row.day === null);
    const inCatalogue = folders.filter((f) => f.inCatalogue).length;
    return {
      photos: total?.photos ?? 0,
      parts: total?.parts ?? 0,
      inCatalogue,
      notInCatalogue: folders.length - inCatalogue,
      waitingForSheet: folders.filter((f) => f.waitingForSheet).length,
      byDay: rows.filter((row) => row.day !== null),
      folderIds: folders.map((f) => f.id),
    };
  }

  /** One sync pass. Never throws: the outcome is kept as the last run. */
  async run(trigger: GoogleDriveSyncRun['trigger']): Promise<void> {
    try {
      await this.leader.runIfLeader(LOCK, LOCK_TTL_SECONDS, async () => {
        const run: GoogleDriveSyncRun = {
          trigger,
          status: 'running',
          startedAt: new Date().toISOString(),
          updatedAt: '',
          imported: 0,
          existing: 0,
          skipped: 0,
          failed: 0,
          remaining: 0,
          settling: 0,
          loose: 0,
          error: null,
        };
        await this.save(run);
        try {
          await this.sync(run);
          run.status = 'done';
        } catch (err) {
          run.status = 'failed';
          run.error = this.explain(err);
          this.logger.error(`Google Drive sync failed: ${run.error}`);
        }
        await this.save(run);
        if (run.imported || run.failed) {
          this.logger.log(
            `Google Drive sync: ${run.imported} imported, ${run.existing} already there, ${run.failed} failed, ${run.remaining} left`,
          );
        }
      });
    } catch (err) {
      this.logger.error(
        `Google Drive sync could not run: ${(err as Error).message}`,
      );
    }
  }

  private async save(run: GoogleDriveSyncRun): Promise<void> {
    run.updatedAt = new Date().toISOString();
    await this.redis.set(STATE_KEY, JSON.stringify(run));
  }

  private explain(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

  private async sync(run: GoogleDriveSyncRun): Promise<void> {
    const deadline = Date.now() + RUN_BUDGET_MS;
    const root = await this.drive.getFolder(this.rootId()).catch((err) => {
      if (err instanceof GoogleDriveError && err.status === 404) {
        throw new Error(
          `The Google Drive folder was not found. Share it with ${this.setup().email} as Viewer.`,
        );
      }
      throw err;
    });
    const folders = await this.drive.list(
      `mimeType = '${DRIVE_FOLDER_MIME}' and trashed = false`,
    );
    const full = await this.needsFullList(run.trigger);
    const since = new Date(Date.now() - RECENT_MS).toISOString();
    const photos = await this.drive.list(
      `(mimeType contains 'image/' or mimeType = 'text/plain') and trashed = false` +
        (full ? '' : ` and createdTime > '${since}'`),
    );
    // A full list also covers photos copied before upload dates were kept.
    const paths = folderPaths(root, folders);
    await this.saveUploadDates(
      photos.map(({ id, createdTime, parents }) => ({
        id,
        uploadedAt: createdTime,
        folders: paths.get(parents?.[0] ?? '') ?? [],
      })),
    );
    // Before copying, so that new photos go into the renamed folder.
    await this.followRenames(run, root, folders, photos);
    const plan = planSync(
      root,
      folders,
      photos,
      await this.finished(run.trigger === 'manual'),
    );
    run.loose = plan.loose;
    run.settling = plan.settling;
    run.remaining = plan.parts.reduce((n, part) => n + part.photos.length, 0);
    await this.save(run);

    let failuresInARow = 0;
    for (const part of plan.parts) {
      let folder: DriveFolderEntry | null = null;
      for (const photo of part.photos) {
        if (Date.now() > deadline) return;
        try {
          if (photo.size > IMAGE_UPLOAD_MAX_FILE_BYTES) {
            await this.record(
              photo,
              part.partNumber,
              'skipped',
              null,
              `Larger than the ${Math.round(IMAGE_UPLOAD_MAX_FILE_BYTES / 1024 / 1024)} MB upload limit`,
            );
            run.skipped++;
          } else {
            folder ??= await this.imageDrive.findOrCreateFolder(
              part.partNumber,
              part.partNumber,
            );
            const result = await this.importPhoto(folder, photo);
            await this.record(
              photo,
              part.partNumber,
              result.status,
              result.assetId,
            );
            // The list above could not date it: it had no asset yet.
            await this.saveUploadDates([
              {
                id: photo.id,
                uploadedAt: photo.addedAt?.toISOString(),
                folders: photo.drivePath.split('/').slice(0, -1),
              },
            ]);
            run[result.status]++;
          }
          failuresInARow = 0;
        } catch (err) {
          run.failed++;
          const message = this.explain(err);
          this.logger.warn(`Photo ${photo.drivePath} failed: ${message}`);
          if (++failuresInARow >= MAX_CONSECUTIVE_FAILURES) {
            throw new Error(
              `Stopped after ${failuresInARow} photos in a row failed: ${message}`,
            );
          }
          await this.record(photo, part.partNumber, 'failed', null, message);
        }
        run.remaining--;
        await this.save(run);
      }
    }
    // Only now is everything the full list showed dealt with.
    if (full) await this.redis.set(FULL_LIST_KEY, String(Date.now()));
  }

  /**
   * Apply folder renames made in Google Drive since the photos were copied. A
   * recent-uploads run sees only the photos it listed; the daily full list and
   * Sync now see them all. A failure here does not stop new photos.
   */
  private async followRenames(
    run: GoogleDriveSyncRun,
    root: DriveItem,
    folders: DriveItem[],
    files: DriveItem[],
  ): Promise<void> {
    try {
      const records = await this.files.query<SyncRecord[]>(
        `SELECT google_file_id AS id, part_number AS "partNumber", asset_id AS "assetId"
           FROM google_drive_sync_files
          WHERE status <> 'failed' AND (google_file_id = ANY($1::text[]) OR asset_id IN (
                SELECT asset_id FROM google_drive_sync_files
                 WHERE google_file_id = ANY($1::text[]) AND asset_id IS NOT NULL))`,
        [files.map((file) => file.id)],
      );
      const plan = planRenames(root, folders, files, records);
      if (plan.blocked) {
        run.renameWarning = `${plan.renames} folder renames in Google Drive at once; none applied. Check that the Drive was not reorganised by mistake.`;
        this.logger.warn(run.renameWarning);
        return;
      }
      if (!plan.files.length) return;
      const result = await this.files.manager.transaction((db) =>
        applyRenames(db, plan.files, (name) =>
          this.imageDrive.drivePrefix(name),
        ),
      );
      run.renamed = result.photos;
      this.logger.log(
        `Google Drive renames: ${result.photos} photos moved, ${result.waiting} waiting`,
      );
    } catch (err) {
      run.renameWarning = `Folder renames could not be applied: ${this.explain(err)}`;
      this.logger.error(run.renameWarning);
    }
  }

  /** Give the photos already in Image Drive their Google Drive upload time and day. */
  private async saveUploadDates(
    photos: Array<{ id: string; uploadedAt?: string; folders: string[] }>,
  ): Promise<void> {
    const dated = photos.flatMap(({ id, uploadedAt, folders }) =>
      uploadedAt
        ? [{ id, uploadedAt, day: folderDay(folders, uploadedAt) }]
        : [],
    );
    for (let i = 0; i < dated.length; i += DATE_BATCH) {
      const batch = dated.slice(i, i + DATE_BATCH);
      await this.files.query(SAVE_UPLOAD_DATES_SQL, [
        batch.map((photo) => photo.id),
        batch.map((photo) => photo.uploadedAt),
        batch.map((photo) => photo.day),
      ]);
    }
  }

  private async needsFullList(
    trigger: GoogleDriveSyncRun['trigger'],
  ): Promise<boolean> {
    if (trigger === 'manual') return true;
    const last = Number(await this.redis.get(FULL_LIST_KEY));
    return !last || Date.now() - last > FULL_LIST_EVERY_MS;
  }

  /** Photos not to look at again. A manual run gives failed ones another go. */
  private async finished(retryAllFailed: boolean): Promise<Set<string>> {
    const rows = await this.files.query<Array<{ id: string }>>(
      `SELECT google_file_id AS id FROM google_drive_sync_files
        WHERE status <> 'failed' OR (NOT $1::boolean AND attempts >= $2)`,
      [retryAllFailed, MAX_ATTEMPTS],
    );
    return new Set(rows.map((row) => row.id));
  }

  private async importPhoto(
    folder: DriveFolderEntry,
    photo: PlannedPhoto,
  ): Promise<{ status: 'imported' | 'existing'; assetId: string | null }> {
    if (photo.mimeType === 'text/plain') {
      const text = await this.drive.download(photo.id);
      await this.imageDrive.saveFolderNotes(folder.id, text.toString('utf8'));
      return { status: 'imported', assetId: null };
    }
    // The studio team may have uploaded this folder by hand already. The same
    // name and size is the same photo; a deleted one stays deleted.
    const sameName = await this.imageDrive.findAssetsByKey(
      folder.id,
      `${folder.s3Prefix}${photo.assetPath}`,
    );
    const twin = sameName.find((asset) => asset.size === photo.size);
    if (twin) {
      return { status: 'existing', assetId: twin.deleted ? null : twin.id };
    }

    const buffer = await this.drive.download(photo.id);
    if (photo.size && buffer.length !== photo.size) {
      throw new Error(
        `Downloaded ${buffer.length} of ${photo.size} bytes from Google Drive`,
      );
    }
    // A different photo with a name that is taken, for example the same part
    // photographed on two days as 01.jpg: keep both.
    const assetPath = sameName.some((asset) => !asset.deleted)
      ? photo.assetPath.replace(/(\.[^./]+)$/, `-${photo.id.slice(-8)}$1`)
      : photo.assetPath;
    const { entry, created } = await this.imageDrive.storeFolderFile(
      folder,
      assetPath,
      buffer,
      photo.mimeType,
      VARIANT_PRIORITY,
      photo.addedAt,
    );
    return { status: created ? 'imported' : 'existing', assetId: entry.id };
  }

  private async record(
    photo: PlannedPhoto,
    partNumber: string,
    status: GoogleDriveSyncFileStatus,
    assetId: string | null,
    error: string | null = null,
  ): Promise<void> {
    await this.files.query(
      `INSERT INTO google_drive_sync_files
         (google_file_id, drive_path, part_number, status, asset_id, attempts, error)
       VALUES ($1, $2, $3, $4, $5, 1, $6)
       ON CONFLICT (google_file_id) DO UPDATE SET
         drive_path = EXCLUDED.drive_path, part_number = EXCLUDED.part_number,
         status = EXCLUDED.status, asset_id = EXCLUDED.asset_id,
         attempts = google_drive_sync_files.attempts + 1,
         error = EXCLUDED.error, updated_at = now()`,
      [
        photo.id,
        photo.drivePath,
        partNumber,
        status,
        assetId,
        error?.slice(0, 1000) ?? null,
      ],
    );
  }
}
