import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  GoogleDriveError,
  googleErrorMessage,
  parseServiceAccountKey,
  serviceAccountToken,
} from '../image-drive-sync/google-drive.client.js';

const SHEETS_URL = 'https://sheets.googleapis.com/v4/spreadsheets';
const FILES_URL = 'https://www.googleapis.com/drive/v3/files';
/** Reaches only files that were shared with the service account. */
const SCOPE =
  'https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive.readonly';
const TIMEOUT_MS = 30_000;
const GOOGLE_SHEET = 'application/vnd.google-apps.spreadsheet';

export type SheetTab = {
  sheetId: number;
  title: string;
  hidden: boolean;
  rowCount: number;
};
export type Spreadsheet = { title: string; timeZone: string; tabs: SheetTab[] };

/** Google said no. `sure` = nothing was changed; false = no usable answer came. */
export class SheetError extends Error {
  constructor(
    message: string,
    readonly sure: boolean,
  ) {
    super(message);
  }
}

/** Google Sheets as the service account that also reads the photo folder. */
@Injectable()
export class GoogleSheetsClient {
  private token: { value: string; expiresAt: number } | null = null;

  constructor(private readonly config: ConfigService) {}

  private key() {
    return parseServiceAccountKey(
      this.config.get<string>('GOOGLE_DRIVE_SERVICE_ACCOUNT_KEY', ''),
    );
  }

  /** The address a sheet has to be shared with; null when not set up. */
  accountEmail(): string | null {
    return this.key()?.client_email ?? null;
  }

  /** Is it a real Google Sheet, and may Omni write in it? */
  async access(id: string): Promise<{ google: boolean; canEdit: boolean }> {
    const file = await this.call<{
      mimeType?: string;
      capabilities?: { canEdit?: boolean };
    }>(
      `${FILES_URL}/${encodeURIComponent(id)}?fields=mimeType,capabilities(canEdit)&supportsAllDrives=true`,
    );
    return {
      google: file.mimeType === GOOGLE_SHEET,
      canEdit: file.capabilities?.canEdit === true,
    };
  }

  async open(id: string): Promise<Spreadsheet> {
    const s = await this.call<{
      properties?: { title?: string; timeZone?: string };
      sheets?: Array<{
        properties: {
          sheetId?: number;
          title: string;
          hidden?: boolean;
          sheetType?: string;
          gridProperties?: { rowCount?: number };
        };
      }>;
    }>(
      `${SHEETS_URL}/${encodeURIComponent(id)}?fields=properties(title,timeZone),sheets(properties(sheetId,title,hidden,sheetType,gridProperties(rowCount)))`,
    );
    return {
      title: s.properties?.title ?? 'Untitled',
      timeZone: s.properties?.timeZone ?? 'UTC',
      tabs: (s.sheets ?? [])
        .filter((t) => (t.properties.sheetType ?? 'GRID') === 'GRID')
        .map(({ properties: p }) => ({
          sheetId: p.sheetId ?? 0,
          title: p.title,
          hidden: p.hidden === true,
          rowCount: p.gridProperties?.rowCount ?? 0,
        })),
    };
  }

  /** The cells of a tab from A1 on, as people see them. */
  async values(id: string, tab: string, maxRows?: number): Promise<string[][]> {
    const range = `'${tab.replace(/'/g, "''")}'!A1:Z${maxRows ?? ''}`;
    const got = await this.call<{ values?: unknown[][] }>(
      `${SHEETS_URL}/${encodeURIComponent(id)}/values/${encodeURIComponent(range)}?valueRenderOption=FORMATTED_VALUE`,
    );
    return (got.values ?? []).map((r) =>
      r.map((c) =>
        typeof c === 'string' || typeof c === 'number' ? String(c) : '',
      ),
    );
  }

  /** All requests or none. Never tried twice here: the caller looks first. */
  async change(id: string, requests: object[]): Promise<void> {
    await this.call(
      `${SHEETS_URL}/${encodeURIComponent(id)}:batchUpdate`,
      { method: 'POST', body: JSON.stringify({ requests }) },
      1,
    );
  }

  private async call<T>(
    url: string,
    init: RequestInit = {},
    tries = 2,
  ): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      const err = await this.once<T>(url, init).then(
        (value) => ({ value }),
        (e: SheetError) => e,
      );
      if ('value' in err) return err.value;
      if (err.sure || attempt >= tries) throw err;
      await new Promise((r) => setTimeout(r, 1_500));
    }
  }

  private async once<T>(url: string, init: RequestInit): Promise<T> {
    const token = await this.accessToken();
    let res: Response;
    let text: string;
    try {
      res = await fetch(url, {
        ...init,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      text = await res.text();
    } catch {
      throw new SheetError('Google Sheets did not answer.', false);
    }
    if (res.ok) return JSON.parse(text || '{}') as T;
    if (res.status === 401) this.token = null;
    throw new SheetError(
      this.explain(res.status, googleErrorMessage(text)),
      res.status < 500,
    );
  }

  private explain(status: number, message: string): string {
    if (/has not been used|is disabled/i.test(message))
      return 'The Google Sheets API is not switched on in the Google project of the service account.';
    if (status === 403 || status === 404)
      return `Omni can't open this sheet. Share it with ${this.accountEmail() ?? 'the service account'} as Editor.`;
    if (/not supported for this document/i.test(message))
      return 'This is an Excel file opened in Google Sheets. In Google Sheets choose File → Save as Google Sheets, and use the link of the new file.';
    if (status === 429)
      return 'Google Sheets is busy. Omni tries again in a few minutes.';
    return `Google Sheets: ${message}`;
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now())
      return this.token.value;
    const key = this.key();
    if (!key)
      throw new SheetError(
        'The Google service account is not set up on the server.',
        true,
      );
    try {
      this.token = await serviceAccountToken(key, SCOPE);
    } catch (err) {
      // Signing in changes nothing in a sheet, so this is always certain.
      throw new SheetError(
        err instanceof GoogleDriveError
          ? err.message
          : 'Google did not answer the sign-in.',
        true,
      );
    }
    return this.token.value;
  }
}
