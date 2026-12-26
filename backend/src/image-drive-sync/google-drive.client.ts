import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createSign } from 'node:crypto';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const FILES_URL = 'https://www.googleapis.com/drive/v3/files';
const SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
export const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';
const REQUEST_TIMEOUT_MS = 60_000;
const MAX_TRIES = 3;

export interface DriveItem {
  id: string;
  name: string;
  mimeType: string;
  parents?: string[];
  /** Bytes, as a string (Drive API). */
  size?: string;
  /** Upload time. modifiedTime is the camera's clock, so it is not used. */
  createdTime?: string;
}

export interface ServiceAccountKey {
  client_email: string;
  private_key: string;
}

export class GoogleDriveError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

/** Accepts the key file's JSON, or that JSON in base64 (safer in a .env file). */
export function parseServiceAccountKey(raw: string): ServiceAccountKey | null {
  const value = raw.trim();
  if (!value) return null;
  let parsed: Partial<ServiceAccountKey>;
  try {
    parsed = JSON.parse(
      value.startsWith('{')
        ? value
        : Buffer.from(value, 'base64').toString('utf8'),
    ) as Partial<ServiceAccountKey>;
  } catch {
    // Never include the value: it is a private key.
    throw new Error(
      'GOOGLE_DRIVE_SERVICE_ACCOUNT_KEY is not a service account JSON key',
    );
  }
  if (!parsed.client_email || !parsed.private_key) {
    throw new Error(
      'GOOGLE_DRIVE_SERVICE_ACCOUNT_KEY has no client_email or private_key',
    );
  }
  return { client_email: parsed.client_email, private_key: parsed.private_key };
}

const base64url = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

/** Signs in as the service account for one scope. Valid for about an hour. */
export async function serviceAccountToken(
  key: ServiceAccountKey,
  scope: string,
): Promise<{ value: string; expiresAt: number }> {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${base64url({ alg: 'RS256', typ: 'JWT' })}.${base64url({
    iss: key.client_email,
    scope,
    aud: TOKEN_URL,
    iat: now,
    exp: now + 3600,
  })}`;
  const signature = createSign('RSA-SHA256')
    .update(unsigned)
    .sign(key.private_key, 'base64url');
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${signature}`,
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new GoogleDriveError(
      res.status,
      `Google sign-in failed: ${googleErrorMessage(await res.text())}`,
      res.status >= 500,
    );
  }
  const data = (await res.json()) as {
    access_token: string;
    expires_in: number;
  };
  return {
    value: data.access_token,
    expiresAt: Date.now() + (data.expires_in - 120) * 1000,
  };
}

/** Read-only Google Drive access as a service account. */
@Injectable()
export class GoogleDriveClient {
  private token: { value: string; expiresAt: number } | null = null;

  constructor(private readonly config: ConfigService) {}

  private key(): ServiceAccountKey | null {
    return parseServiceAccountKey(
      this.config.get<string>('GOOGLE_DRIVE_SERVICE_ACCOUNT_KEY', ''),
    );
  }

  /** The address the Drive folder has to be shared with; null when not set up. */
  accountEmail(): string | null {
    return this.key()?.client_email ?? null;
  }

  async getFolder(folderId: string): Promise<DriveItem> {
    const res = await this.get(
      `${FILES_URL}/${encodeURIComponent(folderId)}?fields=id,name,mimeType&supportsAllDrives=true`,
    );
    return (await res.json()) as DriveItem;
  }

  /** Every item the account can see that matches the query. */
  async list(query: string): Promise<DriveItem[]> {
    const items: DriveItem[] = [];
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({
        q: query,
        pageSize: '1000',
        fields:
          'nextPageToken,files(id,name,mimeType,parents,size,createdTime)',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
      });
      if (pageToken) params.set('pageToken', pageToken);
      const res = await this.get(`${FILES_URL}?${params.toString()}`);
      const page = (await res.json()) as {
        files?: DriveItem[];
        nextPageToken?: string;
      };
      items.push(...(page.files ?? []));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return items;
  }

  async download(fileId: string): Promise<Buffer> {
    return this.withRetries(async () => {
      const res = await this.request(
        `${FILES_URL}/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
      );
      return Buffer.from(await res.arrayBuffer());
    });
  }

  private get(url: string): Promise<Response> {
    return this.withRetries(() => this.request(url));
  }

  private async request(url: string): Promise<Response> {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${await this.accessToken()}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (res.ok) return res;
    const body = await res.text().catch(() => '');
    if (res.status === 401) this.token = null;
    throw new GoogleDriveError(
      res.status,
      googleErrorMessage(body),
      res.status === 401 ||
        res.status === 429 ||
        res.status >= 500 ||
        (res.status === 403 && /rateLimitExceeded/i.test(body)),
    );
  }

  private async withRetries<T>(fn: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await fn();
      } catch (err) {
        // Anything that is not a Drive answer is a network fault or a timeout.
        const retryable = !(err instanceof GoogleDriveError) || err.retryable;
        if (!retryable || attempt >= MAX_TRIES) throw err;
        await new Promise((resolve) => setTimeout(resolve, attempt * 2_000));
      }
    }
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now()) {
      return this.token.value;
    }
    const key = this.key();
    if (!key) {
      throw new GoogleDriveError(0, 'Google Drive is not set up', false);
    }
    this.token = await serviceAccountToken(key, SCOPE);
    return this.token.value;
  }
}

export function googleErrorMessage(body: string): string {
  try {
    const parsed = JSON.parse(body) as {
      error?: { message?: string } | string;
      error_description?: string;
    };
    if (parsed.error_description) return parsed.error_description;
    if (typeof parsed.error === 'string') return parsed.error;
    if (parsed.error?.message) return parsed.error.message;
  } catch {
    // Not JSON.
  }
  return body.slice(0, 200) || 'no details';
}
