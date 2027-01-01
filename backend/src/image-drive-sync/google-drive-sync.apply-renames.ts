import type { EntityManager } from 'typeorm';
import { ImageDriveService } from '../storage/image-drive.service.js';
import type { FileRename } from './google-drive-sync.renames.js';

export interface AppliedRenames {
  /** Photos now in another folder, or whose folder has a new name. */
  photos: number;
  /** Files left for later because a listing is being made from their folder. */
  waiting: number;
}

interface Group {
  folderId: string;
  to: string;
  files: FileRename[];
}

const COUNT_FOLDERS_SQL = `
  UPDATE image_drive_folders f SET updated_at = now(),
         file_count = (SELECT count(*) FROM image_drive_assets a
                        WHERE a.folder_id = f.id AND a.deleted_at IS NULL),
         total_size_bytes = (SELECT coalesce(sum(a.file_size_bytes), 0) FROM image_drive_assets a
                              WHERE a.folder_id = f.id AND a.deleted_at IS NULL)
   WHERE f.id = ANY($1::uuid[])`;

/**
 * Give copied photos the part number their Google Drive folder has now. Only
 * database rows change: the stored files keep their keys, so links to them (in
 * listings too) keep working. Catalogue records and listings are not edited;
 * those still under the old number are noted in the log for a person to check.
 * Run inside a transaction.
 */
export async function applyRenames(
  db: EntityManager,
  files: FileRename[],
  prefixFor: (name: string) => string,
): Promise<AppliedRenames> {
  await db.query(`SET LOCAL lock_timeout = '10s'`);
  await db.query(`LOCK TABLE image_drive_folders IN SHARE ROW EXCLUSIVE MODE`);
  const assets: Array<{ id: string; folderId: string }> = await db.query(
    `SELECT id, folder_id AS "folderId" FROM image_drive_assets
      WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`,
    [files.flatMap((file) => (file.assetId ? [file.assetId] : []))],
  );
  const folderOf = new Map(assets.map((asset) => [asset.id, asset.folderId]));

  const groups = new Map<string, Group>();
  /** Files whose record can be brought up to date. */
  const done: FileRename[] = [];
  for (const file of files) {
    const folderId = file.assetId ? folderOf.get(file.assetId) : undefined;
    // Notes, and photos deleted in Image Drive: there is nothing to move.
    if (!folderId) {
      done.push(file);
      continue;
    }
    const key = `${folderId}\n${ImageDriveService.normalizeFolderName(file.to)}`;
    const group = groups.get(key) ?? { folderId, to: file.to, files: [] };
    group.files.push(file);
    groups.set(key, group);
  }

  const result: AppliedRenames = { photos: 0, waiting: 0 };
  for (const group of groups.values()) {
    const moved = await applyGroup(db, group, prefixFor);
    if (moved === null) {
      result.waiting += group.files.length;
      continue;
    }
    result.photos += moved;
    done.push(...group.files);
  }

  if (done.length) {
    await db.query(
      `UPDATE google_drive_sync_files s
          SET part_number = d.part, drive_path = coalesce(nullif(d.path, ''), s.drive_path), updated_at = now()
         FROM unnest($1::text[], $2::text[], $3::text[]) AS d(id, part, path)
        WHERE s.google_file_id = d.id`,
      [
        done.map((file) => file.fileId),
        done.map((file) => file.to),
        done.map((file) => file.drivePath),
      ],
    );
  }
  return result;
}

/** Moves one folder's photos to one number; null when it has to wait. */
async function applyGroup(
  db: EntityManager,
  { folderId, to, files }: Group,
  prefixFor: (name: string) => string,
): Promise<number | null> {
  const normalized = ImageDriveService.normalizeFolderName(to);
  const partKey = ImageDriveService.normalizePartNumber(to);
  const [source]: Array<{ name: string }> = await db.query(
    `SELECT name FROM image_drive_folders WHERE id = $1`,
    [folderId],
  );
  const [existing]: Array<{ id: string }> = await db.query(
    `SELECT id FROM image_drive_folders WHERE name_normalized = $1`,
    [normalized],
  );
  // Already there, for example renamed by hand in Image Drive first.
  if (existing?.id === folderId) return 0;

  const busy: unknown[] = await db.query(
    `SELECT 1 FROM photo_listing_jobs WHERE folder_id = ANY($1::uuid[]) AND status = 'claimed'`,
    [existing ? [folderId, existing.id] : [folderId]],
  );
  if (busy.length) return null;

  const assetIds = [...new Set(files.map((file) => file.assetId!))];
  const [{ others }]: Array<{ others: number }> = await db.query(
    `SELECT count(*)::int AS others FROM image_drive_assets
      WHERE folder_id = $1 AND deleted_at IS NULL AND NOT (id = ANY($2::uuid[]))`,
    [folderId, assetIds],
  );

  let target = existing?.id ?? folderId;
  const renameFolder = !existing && others === 0;
  if (renameFolder) {
    await db.query(
      `UPDATE image_drive_folders SET name = $2, name_normalized = $3,
              linked_part_number = $2, linked_part_number_normalized = $4, updated_at = now()
        WHERE id = $1`,
      [folderId, to.trim(), normalized, partKey],
    );
  } else {
    if (!existing) {
      // TypeORM gives back rows for INSERT ... RETURNING.
      const [created]: Array<{ id: string }> = await db.query(
        `INSERT INTO image_drive_folders
           (name, name_normalized, s3_prefix, linked_part_number, linked_part_number_normalized)
         VALUES ($1, $2, $3, $1, $4) RETURNING id`,
        [to.trim(), normalized, prefixFor(to), partKey],
      );
      target = created.id;
    }
    await db.query(
      `UPDATE image_drive_assets SET folder_id = $1 WHERE id = ANY($2::uuid[])`,
      [target, assetIds],
    );
    // The folder has nothing left: what was known about it goes with the photos.
    if (others === 0) await moveFolderData(db, folderId, target);
    await db.query(COUNT_FOLDERS_SQL, [[folderId, target]]);
  }

  await db.query(
    `INSERT INTO image_drive_sync_renames
       (old_name, new_name, renamed_folder, from_folder_id, to_folder_id, asset_ids, stale_skus)
     VALUES ($1, $2, $3, $4, $5, $6,
             ARRAY(SELECT sku FROM catalog_products
                    WHERE mpn_normalized = lower($1) AND sku IS NOT NULL LIMIT 50))`,
    [source.name, to.trim(), renameFolder, folderId, target, assetIds],
  );
  return assetIds.length;
}

async function moveFolderData(db: EntityManager, from: string, to: string) {
  await db.query(
    `UPDATE image_drive_folders n SET notes = o.notes FROM image_drive_folders o
      WHERE n.id = $2 AND o.id = $1 AND n.notes IS NULL AND o.notes IS NOT NULL`,
    [from, to],
  );
  for (const table of ['photo_listing_jobs', 'photo_folder_stickers']) {
    await db.query(
      `UPDATE ${table} SET folder_id = $2
        WHERE folder_id = $1 AND NOT EXISTS (SELECT 1 FROM ${table} WHERE folder_id = $2)`,
      [from, to],
    );
  }
  await db.query(
    `UPDATE photo_sheet_rows SET folder_ids = array_replace(folder_ids, $1::uuid, $2::uuid)
      WHERE $1::uuid = ANY(folder_ids) AND NOT ($2::uuid = ANY(folder_ids))`,
    [from, to],
  );
}
