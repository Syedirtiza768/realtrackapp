import { resolveFolderUploadPath } from '../storage/utils/image-drive-folder-upload.util.js';
import type { DriveItem } from './google-drive.client.js';
import { fileName, folderPaths } from './google-drive-sync.plan.js';

/** More folder renames than this in one run look like a reorganised Drive. */
export const MAX_RENAMES_PER_RUN = 100;

/** What the sync recorded about a Google Drive file it has dealt with. */
export interface SyncRecord {
  id: string;
  partNumber: string;
  assetId: string | null;
}

export interface FileRename {
  fileId: string;
  assetId: string | null;
  from: string;
  to: string;
  drivePath: string;
}

export interface RenamePlan {
  files: FileRename[];
  /** Different pairs of old and new part number among `files`. */
  renames: number;
  /** True when there are too many to apply; `files` is then empty. */
  blocked: boolean;
}

const same = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Which copied files now sit under another part number in Google Drive than the
 * one recorded. Only a change in Drive counts, so a folder renamed by hand in
 * Image Drive is left alone. A file moved out of every part folder stays.
 */
export function planRenames(
  root: Pick<DriveItem, 'id' | 'name'>,
  folders: DriveItem[],
  files: DriveItem[],
  records: SyncRecord[],
): RenamePlan {
  const paths = folderPaths(root, folders);
  const byId = new Map(files.map((file) => [file.id, file]));
  const changed: FileRename[] = [];
  /** Photo → the part numbers its Google Drive copies are under. */
  const targets = new Map<string, Set<string>>();

  for (const record of records) {
    const file = byId.get(record.id);
    const parent = paths.get(file?.parents?.[0] ?? '');
    let to = record.partNumber;
    let drivePath = '';
    if (file && parent && parent.length > 1) {
      drivePath = [...parent, fileName(file)].join('/');
      to =
        resolveFolderUploadPath(drivePath.slice(parent[0].length + 1))
          ?.partNumber ?? record.partNumber;
    }
    if (record.assetId) {
      const set = targets.get(record.assetId) ?? new Set<string>();
      targets.set(record.assetId, set.add(to.trim().toLowerCase()));
    }
    if (!same(record.partNumber, to)) {
      changed.push({
        fileId: record.id,
        assetId: record.assetId,
        from: record.partNumber,
        to,
        drivePath,
      });
    }
  }

  // One photo, two Drive copies under different numbers: nobody can tell which.
  const clear = changed.filter(
    (file) => !file.assetId || targets.get(file.assetId)!.size === 1,
  );
  const renames = new Set(
    clear.map((file) => `${file.from}\n${file.to}`.toLowerCase()),
  ).size;
  const blocked = renames > MAX_RENAMES_PER_RUN;
  return { files: blocked ? [] : clear, renames, blocked };
}
