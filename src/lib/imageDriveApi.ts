import { fetchWithAuth } from './authApi';
import type { ImageDriveFolderFile } from './imageDriveUpload';

const API = '/api';

export interface DriveFileEntry {
  id: string;
  folderId: string;
  filename: string;
  cdnUrl: string;
  s3Key: string;
  s3KeyThumb: string | null;
  s3KeyMedium: string | null;
  mimeType: string | null;
  fileSizeBytes: number;
  width: number | null;
  height: number | null;
  blurhash: string | null;
  createdAt: string;
}

export interface DriveFolderEntry {
  id: string;
  name: string;
  s3Prefix: string;
  linkedPartNumber: string | null;
  fileCount: number;
  totalSizeBytes: number;
  createdAt: string;
  updatedAt: string;
  /** Day of its newest photo; only in the folder list. */
  newestPhotoAt?: string | null;
  thumbnailUrls: string[];
}

export interface BatchLookupResult {
  results: Record<string, DriveFileEntry[]>;
  summary: Array<{ partNumber: string; count: number }>;
}

export interface DriveStats {
  totalFolders: number;
  totalFiles: number;
  totalSizeBytes: number;
}

export interface DriveSearchResponse {
  items: Array<DriveFileEntry & { folderName: string }>;
  total: number;
  page: number;
  totalPages: number;
}

export interface FileListResponse {
  items: DriveFileEntry[];
  total: number;
  page: number;
  totalPages: number;
}

// ─── Folders ─────────────────────────────────────────────────

export async function listFolders(): Promise<DriveFolderEntry[]> {
  return fetchWithAuth<DriveFolderEntry[]>(`${API}/image-drive/folders`);
}

export async function createFolder(
  name: string,
  linkedPartNumber?: string,
): Promise<DriveFolderEntry> {
  return fetchWithAuth<DriveFolderEntry>(`${API}/image-drive/folders`, {
    method: 'POST',
    body: JSON.stringify({ name, linkedPartNumber }),
  });
}

export async function updateFolder(
  folderId: string,
  updates: { name?: string; linkedPartNumber?: string | null },
): Promise<DriveFolderEntry> {
  return fetchWithAuth<DriveFolderEntry>(
    `${API}/image-drive/folders/${folderId}`,
    {
      method: 'PATCH',
      body: JSON.stringify(updates),
    },
  );
}

export async function deleteFolder(folderId: string): Promise<void> {
  await fetchWithAuth(`${API}/image-drive/folders/${folderId}`, {
    method: 'DELETE',
  });
}

// ─── Files ───────────────────────────────────────────────────

export async function listFiles(
  folderId: string,
  page = 1,
  limit = 50,
): Promise<FileListResponse> {
  const params = new URLSearchParams({
    page: String(page),
    limit: String(limit),
  });
  return fetchWithAuth<FileListResponse>(
    `${API}/image-drive/folders/${folderId}/files?${params}`,
  );
}

export async function uploadToFolder(
  folderId: string,
  files: File[],
  onProgress?: (pct: number) => void,
): Promise<{ uploaded: number; files: Array<{ filename: string; cdnUrl: string; s3Key: string }> }> {
  const formData = new FormData();
  for (const file of files) {
    formData.append('files', file);
  }

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API}/image-drive/folders/${folderId}/upload`);

    const token = localStorage.getItem('mk_auth_token');
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);

    if (onProgress) {
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) {
          onProgress(Math.round((e.loaded / e.total) * 100));
        }
      };
    }

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(JSON.parse(xhr.responseText));
      } else {
        reject(new Error(`Upload failed: ${xhr.status}`));
      }
    };
    xhr.onerror = () => reject(new Error('Upload network error'));
    xhr.send(formData);
  });
}

export async function uploadAutoCreate(
  folderName: string,
  files: File[],
  partNumber?: string,
  onProgress?: (pct: number) => void,
): Promise<{
  folderId: string;
  folderName: string;
  uploaded: number;
  files: Array<{ filename: string; cdnUrl: string; s3Key: string }>;
}> {
  const formData = new FormData();
  formData.append('folderId', 'auto');
  formData.append('folderName', folderName);
  if (partNumber) formData.append('partNumber', partNumber);
  for (const file of files) {
    formData.append('files', file);
  }

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API}/image-drive/upload`);

    const token = localStorage.getItem('mk_auth_token');
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);

    if (onProgress) {
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) {
          onProgress(Math.round((e.loaded / e.total) * 100));
        }
      };
    }

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(JSON.parse(xhr.responseText));
      } else {
        reject(new Error(`Upload failed: ${xhr.status}`));
      }
    };
    xhr.onerror = () => reject(new Error('Upload network error'));
    xhr.send(formData);
  });
}

export interface FolderUploadResult {
  uploaded: number;
  skipped: number;
  unassigned: number;
  folders: Array<{
    folderName: string;
    partNumber: string | null;
    uploaded: number;
  }>;
}

const FOLDER_UPLOAD_BATCH_SIZE = 50;

async function uploadFolderBatch(
  files: ImageDriveFolderFile[],
  topLevelFolderName: string,
  onProgress?: (pct: number) => void,
): Promise<FolderUploadResult> {
  const formData = new FormData();
  formData.append('topLevelFolderName', topLevelFolderName);
  formData.append(
    'filePaths',
    JSON.stringify(files.map((item) => item.relativePath)),
  );
  for (const item of files) {
    // The path is sent separately so Multer never has to interpret a browser
    // supplied filename as a directory or S3 key.
    formData.append('files', item.file, item.file.name);
  }

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API}/image-drive/upload-folder`);

    const token = localStorage.getItem('mk_auth_token');
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);

    if (onProgress) {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) {
          onProgress(Math.round((event.loaded / event.total) * 100));
        }
      };
    }

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText) as FolderUploadResult);
        } catch {
          reject(new Error('Upload response was not valid JSON'));
        }
      } else {
        reject(new Error(`Folder upload failed: ${xhr.status}`));
      }
    };
    xhr.onerror = () => reject(new Error('Folder upload network error'));
    xhr.send(formData);
  });
}

/** Upload a directory tree in API-sized chunks while preserving progress. */
export async function uploadFolder(
  files: ImageDriveFolderFile[],
  onProgress?: (pct: number) => void,
): Promise<FolderUploadResult> {
  if (files.length === 0) {
    return { uploaded: 0, skipped: 0, unassigned: 0, folders: [] };
  }

  const topLevelFolderName = files[0].relativePath.split(/[\\/]/)[0] || 'Folder Upload';
  const batches: ImageDriveFolderFile[][] = [];
  for (let i = 0; i < files.length; i += FOLDER_UPLOAD_BATCH_SIZE) {
    batches.push(files.slice(i, i + FOLDER_UPLOAD_BATCH_SIZE));
  }

  const merged: FolderUploadResult = {
    uploaded: 0,
    skipped: 0,
    unassigned: 0,
    folders: [],
  };
  const folderByKey = new Map<string, FolderUploadResult['folders'][number]>();

  for (const [index, batch] of batches.entries()) {
    const result = await uploadFolderBatch(batch, topLevelFolderName, (pct) => {
      onProgress?.(
        Math.round(((index + pct / 100) / batches.length) * 100),
      );
    });
    merged.uploaded += result.uploaded;
    merged.skipped += result.skipped;
    merged.unassigned += result.unassigned;
    for (const folder of result.folders) {
      const key = folder.partNumber
        ? folder.partNumber.toLowerCase().replace(/[\s\-_./\\]+/g, '')
        : `folder:${folder.folderName.toLowerCase()}`;
      const existing = folderByKey.get(key);
      if (existing) existing.uploaded += folder.uploaded;
      else folderByKey.set(key, { ...folder });
    }
  }

  merged.folders = [...folderByKey.values()];
  onProgress?.(100);
  return merged;
}

export async function deleteFile(fileId: string): Promise<void> {
  await fetchWithAuth(`${API}/image-drive/files/${fileId}`, {
    method: 'DELETE',
  });
}

export async function getFile(fileId: string): Promise<DriveFileEntry> {
  return fetchWithAuth<DriveFileEntry>(`${API}/image-drive/files/${fileId}`);
}

export async function bulkDeleteFiles(
  fileIds: string[],
): Promise<{ deleted: number; failed: string[] }> {
  return fetchWithAuth<{ deleted: number; failed: string[] }>(
    `${API}/image-drive/files/bulk-delete`,
    {
      method: 'POST',
      body: JSON.stringify({ fileIds }),
    },
  );
}

// ─── Lookup (auto-attach) ────────────────────────────────────

export async function lookupDriveImages(
  partNumber: string,
): Promise<DriveFileEntry[]> {
  const res = await fetchWithAuth<{
    partNumber: string;
    images: DriveFileEntry[];
    count: number;
  }>(`${API}/image-drive/lookup/${encodeURIComponent(partNumber)}`);
  return res.images;
}

export async function batchLookupDriveImages(
  partNumbers: string[],
): Promise<BatchLookupResult> {
  return fetchWithAuth<BatchLookupResult>(`${API}/image-drive/lookup`, {
    method: 'POST',
    body: JSON.stringify({ partNumbers }),
  });
}

// ─── Search ──────────────────────────────────────────────────

export async function searchDrive(
  query: string,
  page = 1,
  limit = 50,
): Promise<DriveSearchResponse> {
  const params = new URLSearchParams({
    q: query,
    page: String(page),
    limit: String(limit),
  });
  return fetchWithAuth<DriveSearchResponse>(
    `${API}/image-drive/search?${params}`,
  );
}

// ─── Google Drive sync ───────────────────────────────────────

export interface GoogleDriveSyncRun {
  trigger: 'schedule' | 'manual';
  status: 'running' | 'done' | 'failed';
  startedAt: string;
  updatedAt: string;
  imported: number;
  existing: number;
  skipped: number;
  failed: number;
  remaining: number;
  settling: number;
  loose: number;
  renamed?: number;
  renameWarning?: string | null;
  error: string | null;
}

export interface GoogleDriveSyncStatus {
  configured: boolean;
  folderUrl: string | null;
  accountEmail: string | null;
  setupError: string | null;
  running: boolean;
  lastRun: GoogleDriveSyncRun | null;
  totals: { imported: number; existing: number; skipped: number; failed: number };
  staleCatalogue?: Array<{ sku: string; oldNumber: string; newNumber: string }>;
}

export async function getGoogleDriveSync(): Promise<GoogleDriveSyncStatus> {
  return fetchWithAuth<GoogleDriveSyncStatus>(`${API}/image-drive/google-sync`);
}

export async function startGoogleDriveSync(): Promise<{ started: boolean }> {
  return fetchWithAuth<{ started: boolean }>(`${API}/image-drive/google-sync/run`, {
    method: 'POST',
  });
}

// ─── Stats ───────────────────────────────────────────────────

export async function getDriveStats(): Promise<DriveStats> {
  return fetchWithAuth<DriveStats>(`${API}/image-drive/stats`);
}

// ─── Google Drive sync summary ───────────────────────────────

export interface GoogleDriveSyncSummary {
  photos: number;
  parts: number;
  inCatalogue: number;
  notInCatalogue: number;
  waitingForSheet: number;
  byDay: Array<{ day: string; shift: string | null; photos: number; parts: number }>;
  folderIds: string[];
}

export async function getGoogleDriveSyncSummary(range: {
  from: string;
  to: string;
}): Promise<GoogleDriveSyncSummary> {
  const query = new URLSearchParams({
    ...range,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  return fetchWithAuth<GoogleDriveSyncSummary>(`${API}/image-drive/google-sync/summary?${query}`);
}
