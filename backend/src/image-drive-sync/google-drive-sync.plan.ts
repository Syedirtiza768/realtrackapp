import { resolveFolderUploadPath } from '../storage/utils/image-drive-folder-upload.util.js';
import type { DriveItem } from './google-drive.client.js';

/** A part folder is left alone until its newest photo is this old. */
export const SETTLE_MS = 5 * 60_000;

export interface PlannedPhoto {
  id: string;
  mimeType: string;
  size: number;
  /** Path inside the part folder, the same as a folder upload would give it. */
  assetPath: string;
  drivePath: string;
  /** When it was put in Google Drive. */
  addedAt?: Date;
}

export interface PartFolderPlan {
  partNumber: string;
  photos: PlannedPhoto[];
}

export interface SyncPlan {
  parts: PartFolderPlan[];
  /** Photos not inside any part-number folder. */
  loose: number;
  /** Photos in folders someone may still be uploading to or renaming. */
  settling: number;
}

const DAY_FOLDER =
  /^(\d{1,2})[\s._-]+(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*[\s._-]+(\d{4})$/i;
const MONTHS = 'JANFEBMARAPRMAYJUNJULAUGSEPOCTNOVDEC';
/** Further from the upload than this, the folder's date is a typing mistake. */
const MAX_DAYS_OFF = 60;

/** The day (`2026-12-28`) of the day folder (`28 DEC 2026`) among these folders. */
export function folderDay(
  folders: string[],
  uploadedAt: string,
): string | null {
  for (const name of [...folders].reverse()) {
    const [, day, month, year] = DAY_FOLDER.exec(name.trim()) ?? [];
    if (!day) continue;
    const time = Date.UTC(
      Number(year),
      MONTHS.indexOf(month.toUpperCase()) / 3,
      Number(day),
    );
    const daysOff = Math.abs(time - Date.parse(uploadedAt)) / 86_400_000;
    const date = new Date(time);
    return date.getUTCDate() === Number(day) && daysOff <= MAX_DAYS_OFF
      ? date.toISOString().slice(0, 10)
      : null;
  }
  return null;
}

type RootFolder = Pick<DriveItem, 'id' | 'name'>;

/** Slashes are legal in Drive names but are path separators to us. */
const segment = (name: string) => name.replace(/[/\\]/g, '_').trim() || '_';

export function fileName(item: DriveItem): string {
  const name = segment(item.name);
  if (/\.[a-z0-9]{2,5}$/i.test(name)) return name;
  const ext = item.mimeType.split('/')[1]?.replace(/[^a-z0-9].*$/i, '');
  return `${name}.${!ext || ext === 'jpeg' ? 'jpg' : ext}`;
}

/** Folder id → names from the root down; folders outside the root are left out. */
export function folderPaths(
  root: RootFolder,
  folders: DriveItem[],
): Map<string, string[]> {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const paths = new Map<string, string[] | null>([
    [root.id, [segment(root.name)]],
  ]);
  const resolve = (id: string | undefined): string[] | null => {
    if (!id) return null;
    const known = paths.get(id);
    if (known !== undefined) return known;
    paths.set(id, null); // also ends a parent loop
    const folder = byId.get(id);
    const parent = folder ? resolve(folder.parents?.[0]) : null;
    const path = parent ? [...parent, segment(folder!.name)] : null;
    paths.set(id, path);
    return path;
  };
  folders.forEach((folder) => resolve(folder.id));
  return new Map(
    [...paths].filter(
      (entry): entry is [string, string[]] => entry[1] !== null,
    ),
  );
}

/**
 * Decide which photos to import and into which part folder, with the same rules
 * as a folder upload: the deepest part-number folder above a photo wins. Newest
 * part folders come first, so a backlog never holds up today's photos.
 */
export function planSync(
  root: RootFolder,
  folders: DriveItem[],
  photos: DriveItem[],
  done: ReadonlySet<string>,
  now = Date.now(),
): SyncPlan {
  const paths = folderPaths(root, folders);
  const groups = new Map<string, PartFolderPlan & { newest: number }>();
  let loose = 0;

  for (const photo of photos) {
    const parent = paths.get(photo.parents?.[0] ?? '');
    if (!parent || done.has(photo.id)) continue;
    const isText = photo.mimeType === 'text/plain';
    const drivePath = [...parent, fileName(photo)].join('/');
    // The root is not passed as a candidate: it is never a part itself.
    const resolved =
      parent.length > 1
        ? resolveFolderUploadPath(drivePath.slice(parent[0].length + 1))
        : null;
    if (!resolved?.partNumber) {
      if (!isText) loose++;
      continue;
    }
    const key = resolved.partNumber.toLowerCase();
    const group = groups.get(key) ?? {
      partNumber: resolved.partNumber,
      photos: [],
      newest: 0,
    };
    group.newest = Math.max(
      group.newest,
      Date.parse(photo.createdTime ?? '') || 0,
    );
    group.photos.push({
      id: photo.id,
      mimeType: photo.mimeType,
      size: Number(photo.size ?? 0),
      assetPath: resolved.assetPath,
      drivePath,
      addedAt: photo.createdTime ? new Date(photo.createdTime) : undefined,
    });
    groups.set(key, group);
  }

  let settling = 0;
  const parts: PartFolderPlan[] = [];
  for (const group of [...groups.values()].sort(
    (a, b) => b.newest - a.newest,
  )) {
    if (now - group.newest < SETTLE_MS) {
      settling += group.photos.length;
      continue;
    }
    // Image Drive shows photos in the order they were added. The same part
    // photographed on two days is two items: keep each day's photos together.
    group.photos.sort((a, b) =>
      a.drivePath.localeCompare(b.drivePath, 'en', { numeric: true }),
    );
    parts.push({ partNumber: group.partNumber, photos: group.photos });
  }
  return { parts, loose, settling };
}
