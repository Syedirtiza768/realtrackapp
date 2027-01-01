import { generateKeyPairSync, createVerify } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { ImageDriveService } from '../storage/image-drive.service.js';
import { folderDay, planSync, SETTLE_MS } from './google-drive-sync.plan.js';
import {
  MAX_RENAMES_PER_RUN,
  planRenames,
} from './google-drive-sync.renames.js';
import {
  GoogleDriveSyncService,
  SAVE_UPLOAD_DATES_SQL,
  type GoogleDriveSyncRun,
} from './google-drive-sync.service.js';
import {
  DRIVE_FOLDER_MIME,
  GoogleDriveClient,
  GoogleDriveError,
  parseServiceAccountKey,
  type DriveItem,
} from './google-drive.client.js';

const NOW = Date.parse('2026-12-21T12:00:00Z');
const OLD = '2026-12-18T12:00:00Z';
const root = { id: 'root', name: 'STUDIO IMAGES', mimeType: DRIVE_FOLDER_MIME };
const dir = (id: string, name: string, parent: string): DriveItem => ({
  id,
  name,
  mimeType: DRIVE_FOLDER_MIME,
  parents: [parent],
});
const img = (
  id: string,
  name: string,
  parent: string,
  createdTime = OLD,
  size = 3,
): DriveItem => ({
  id,
  name,
  mimeType: 'image/jpeg',
  parents: [parent],
  size: String(size),
  createdTime,
});

const folders = [
  dir('morning', 'MORNING SHIFT', 'root'),
  dir('d18', '18 DEC 2026', 'morning'),
  dir('p1', '8K0864376', 'd18'),
  dir('p1angles', 'angles', 'p1'),
  dir('p2', '1K0 123/456', 'd18'),
  dir('new', 'New folder (2)', 'd18'),
  dir('other', '9999999', 'somewhere-else'),
];

describe('planSync', () => {
  it('imports photos of part folders only, at any depth', () => {
    const plan = planSync(
      root,
      folders,
      [
        img('a10', '10.jpg', 'p1'),
        img('a2', '2.jpg', 'p1'),
        img('deep', 'side.jpg', 'p1angles'),
        img('b', 'IMG', 'p2'),
        img('loose-date', 'x.jpg', 'd18'),
        img('loose-root', 'x.jpg', 'root'),
        img('unnamed', 'x.jpg', 'new'),
        img('outside', 'x.jpg', 'other'),
        img('seen', '3.jpg', 'p1'),
      ],
      new Set(['seen']),
      NOW,
    );
    expect(
      plan.parts.map((p) => [p.partNumber, p.photos.map((x) => x.assetPath)]),
    ).toEqual([
      ['8K0864376', ['2.jpg', '10.jpg', 'angles/side.jpg']],
      ['1K0 123_456', ['IMG.jpg']],
    ]);
    expect(plan.loose).toBe(3);
    expect(plan.settling).toBe(0);
  });

  it('waits for a folder that is still being filled, and puts new ones first', () => {
    const plan = planSync(
      root,
      folders,
      [
        img('a', '1.jpg', 'p1', OLD),
        img('a2', '2.jpg', 'p1', new Date(NOW - SETTLE_MS / 2).toISOString()),
        img('b', '1.jpg', 'p2', OLD),
      ],
      new Set(),
      NOW,
    );
    expect(plan.parts.map((p) => p.partNumber)).toEqual(['1K0 123_456']);
    expect(plan.settling).toBe(2);

    const later = planSync(
      root,
      folders,
      [
        img('b', '1.jpg', 'p2', OLD),
        img('a', '1.jpg', 'p1', '2026-12-20T00:00:00Z'),
      ],
      new Set(),
      NOW,
    );
    expect(later.parts.map((p) => p.partNumber)).toEqual([
      '8K0864376',
      '1K0 123_456',
    ]);
  });

  it('keeps the photos of each day together', () => {
    const plan = planSync(
      root,
      [
        ...folders,
        dir('d19', '19 DEC 2026', 'morning'),
        dir('p1b', '8K0864376', 'd19'),
      ],
      [
        img('b1', '01.jpg', 'p1b'),
        img('a2', '02.jpg', 'p1'),
        img('b2', '02.jpg', 'p1b'),
        img('a1', '01.jpg', 'p1'),
      ],
      new Set(),
      NOW,
    );
    expect(plan.parts[0].photos.map((p) => p.id)).toEqual([
      'a1',
      'a2',
      'b1',
      'b2',
    ]);
  });

  it('never treats the synced folder itself as a part', () => {
    const plan = planSync(
      { id: 'root', name: 'STUDIO 2026' },
      [],
      [img('a', '1.jpg', 'root')],
      new Set(),
      NOW,
    );
    expect(plan).toEqual({ parts: [], loose: 1, settling: 0 });
  });
});

describe('folderDay', () => {
  const day = (path: string, uploaded = '2026-12-28T21:26:00Z') =>
    folderDay(path.split('/'), uploaded);

  it('is the day of the nearest day folder, whenever the photo came in', () => {
    expect(day('STUDIO IMAGES/MORNING SHIFT/28 DEC 2026/51068610')).toBe(
      '2026-12-28',
    );
    expect(
      day(
        'STUDIO IMAGES/ZISHAN/29 Dec 2026/4H0857706D',
        '2026-12-31T10:00:00Z',
      ),
    ).toBe('2026-12-29');
    expect(
      day('STUDIO IMAGES/29 AUG 2026/29 AUG/10834110', '2026-08-29T10:00:00Z'),
    ).toBe('2026-08-29');
    expect(day('27 DEC 2026/28  december 2026 /51068610')).toBe('2026-12-28');
  });

  it('is unknown without one, and for a date that cannot be right', () => {
    expect(day('STUDIO IMAGES/MORNING SHIFT/4H0971160A')).toBeNull();
    expect(
      day('STUDIO IMAGES/31 FEB 2027/51068610', '2027-02-28T10:00:00Z'),
    ).toBeNull();
    expect(
      day('STUDIO IMAGES/02 JAN 2026/51068610', '2027-01-02T10:00:00Z'),
    ).toBeNull();
    expect(day('')).toBeNull();
  });
});

type Asset = { id: string; key: string; size: number; deleted: boolean };

function setup(photos: DriveItem[], assets: Asset[] = []) {
  const rows = new Map<string, { status: string; attempts: number }>();
  const stored: string[] = [];
  const dated: Array<[string, string, string | null]> = [];
  let state = '';
  const kv = new Map<string, string>();
  const drive = {
    accountEmail: () => 'sync@example.iam.gserviceaccount.com',
    getFolder: jest.fn(() => Promise.resolve(root)),
    list: jest.fn((q: string) =>
      Promise.resolve(q.includes('image/') ? photos : folders),
    ),
    download: jest.fn(() => Promise.resolve(Buffer.from('abc'))),
  };
  const imageDrive = {
    findOrCreateFolder: jest.fn((name: string) =>
      Promise.resolve({ id: `f-${name}`, s3Prefix: `image-drive/${name}/` }),
    ),
    findAssetsByKey: jest.fn((_folder: string, key: string) =>
      Promise.resolve(assets.filter((a) => a.key === key)),
    ),
    storeFolderFile: jest.fn((folder: { s3Prefix: string }, path: string) => {
      stored.push(folder.s3Prefix + path);
      return Promise.resolve({ entry: { id: `asset-${path}` }, created: true });
    }),
  };
  const files = {
    query: jest.fn((sql: string, params: unknown[] = []) => {
      if (sql === SAVE_UPLOAD_DATES_SQL) {
        const [ids, times, days] = params as [
          string[],
          string[],
          Array<string | null>,
        ];
        ids.forEach((id, i) => dated.push([id, times[i], days[i]]));
        return Promise.resolve([[], ids.length]);
      }
      if (sql.includes('INSERT')) {
        const id = params[0] as string;
        rows.set(id, {
          status: params[3] as string,
          attempts: (rows.get(id)?.attempts ?? 0) + 1,
        });
        return Promise.resolve([]);
      }
      if (sql.includes('GROUP BY')) return Promise.resolve([]);
      // No photo here is under another name than when it was copied.
      if (sql.includes('part_number AS') || sql.includes('stale_skus'))
        return Promise.resolve([]);
      const [retryAll, max] = params as [boolean, number];
      return Promise.resolve(
        [...rows]
          .filter(
            ([, r]) =>
              r.status !== 'failed' || (!retryAll && r.attempts >= max),
          )
          .map(([id]) => ({ id })),
      );
    }),
  };
  const redis = {
    get: (key: string) => Promise.resolve(kv.get(key) ?? null),
    set: (key: string, value: string) => {
      kv.set(key, value);
      if (key.endsWith('last-run')) state = value;
      return Promise.resolve('OK');
    },
  };
  const service = new GoogleDriveSyncService(
    files as never,
    redis as never,
    { get: () => 'root' } as unknown as ConfigService,
    drive as never,
    imageDrive as never,
    {
      runIfLeader: async (_: string, __: number, fn: () => Promise<void>) => {
        await fn();
        return true;
      },
    } as never,
  );
  return {
    service,
    drive,
    imageDrive,
    rows,
    stored,
    dated,
    last: () => JSON.parse(state) as GoogleDriveSyncRun,
  };
}

describe('GoogleDriveSyncService', () => {
  it('files each photo under its part number once', async () => {
    const t = setup([img('a', '1.jpg', 'p1'), img('b', '2.jpg', 'p1')]);
    await t.service.run('schedule');
    await t.service.run('schedule');
    expect(t.stored).toEqual([
      'image-drive/8K0864376/1.jpg',
      'image-drive/8K0864376/2.jpg',
    ]);
    expect(t.imageDrive.findOrCreateFolder).toHaveBeenCalledWith(
      '8K0864376',
      '8K0864376',
    );
    expect(t.last()).toMatchObject({ status: 'done', imported: 0 });
    // The queue orders by when the photo was put in Google Drive.
    expect(t.imageDrive.storeFolderFile.mock.calls[0]).toContainEqual(
      new Date(OLD),
    );
  });

  it('leaves photos that were uploaded by hand or deleted there', async () => {
    const key = (n: string) => `image-drive/8K0864376/${n}`;
    const t = setup(
      [img('a', '1.jpg', 'p1'), img('b', '2.jpg', 'p1')],
      [
        { id: 'x', key: key('1.jpg'), size: 3, deleted: false },
        { id: 'y', key: key('2.jpg'), size: 3, deleted: true },
      ],
    );
    await t.service.run('schedule');
    expect(t.drive.download).not.toHaveBeenCalled();
    expect(t.last()).toMatchObject({ existing: 2, imported: 0 });
  });

  it('gives photos already in Image Drive their Google Drive upload date', async () => {
    const t = setup(
      [img('a', '1.jpg', 'p1')],
      [
        {
          id: 'x',
          key: 'image-drive/8K0864376/1.jpg',
          size: 3,
          deleted: false,
        },
      ],
    );
    await t.service.run('schedule');
    // Once for the list, and again when the photo is matched to its twin.
    expect(t.dated).toEqual([
      ['a', OLD, '2026-12-18'],
      ['a', new Date(OLD).toISOString(), '2026-12-18'],
    ]);
    // Photos dealt with before are covered by every later list.
    await t.service.run('schedule');
    expect(t.dated).toHaveLength(3);
  });

  it('keeps both photos when a different one already has the name', async () => {
    const t = setup(
      [img('drivefile-12345678', '01.jpg', 'p1')],
      [
        {
          id: 'x',
          key: 'image-drive/8K0864376/01.jpg',
          size: 999,
          deleted: false,
        },
      ],
    );
    await t.service.run('schedule');
    expect(t.stored).toEqual(['image-drive/8K0864376/01-12345678.jpg']);
  });

  it('skips photos over the upload limit', async () => {
    const t = setup([img('big', '1.jpg', 'p1', OLD, 50 * 1024 * 1024)]);
    await t.service.run('schedule');
    expect(t.rows.get('big')?.status).toBe('skipped');
    expect(t.imageDrive.findOrCreateFolder).not.toHaveBeenCalled();
  });

  it('retries a failed photo five times, then only on a manual run', async () => {
    const t = setup([img('a', '1.jpg', 'p1')]);
    t.drive.download.mockRejectedValue(new Error('broken'));
    for (let i = 0; i < 7; i++) await t.service.run('schedule');
    expect(t.drive.download).toHaveBeenCalledTimes(5);
    t.drive.download.mockResolvedValue(Buffer.from('abc'));
    await t.service.run('manual');
    expect(t.rows.get('a')?.status).toBe('imported');
  });

  it('does not store a cut-off download', async () => {
    const t = setup([img('a', '1.jpg', 'p1', OLD, 10)]);
    await t.service.run('schedule');
    expect(t.stored).toEqual([]);
    expect(t.rows.get('a')?.status).toBe('failed');
  });

  it('lists everything once a day and only recent uploads in between', async () => {
    const t = setup([img('a', '1.jpg', 'p1')]);
    await t.service.run('schedule');
    await t.service.run('schedule');
    await t.service.run('manual');
    const queries = t.drive.list.mock.calls
      .map(([q]) => q)
      .filter((q) => q.includes('image/'));
    expect(queries.map((q) => q.includes('createdTime >'))).toEqual([
      false,
      true,
      false,
    ]);
  });

  it('stops when everything fails', async () => {
    const t = setup(
      Array.from({ length: 20 }, (_, i) => img(`a${i}`, `${i}.jpg`, 'p1')),
    );
    t.drive.download.mockRejectedValue(new Error('S3 down'));
    await t.service.run('schedule');
    expect(t.drive.download).toHaveBeenCalledTimes(5);
    expect(t.last().status).toBe('failed');
    expect(t.last().error).toContain('S3 down');
  });

  it('says how to fix a folder that is not shared', async () => {
    const t = setup([]);
    t.drive.getFolder.mockRejectedValue(
      new GoogleDriveError(404, 'File not found', false),
    );
    await t.service.run('schedule');
    expect(t.last().error).toContain('sync@example.iam.gserviceaccount.com');
  });
});

describe('ImageDriveService.storeFolderFile', () => {
  it('stores the object, adds the row and queues thumbnails', async () => {
    const storage = {
      putObject: jest.fn(() => Promise.resolve()),
      getCdnUrl: (key: string) => `https://cdn/${key}`,
      queueDriveVariantGeneration: jest.fn(() => Promise.resolve()),
    };
    const service = new ImageDriveService(
      {} as never,
      // No other folder holds the key.
      { findOne: () => Promise.resolve(null) } as never,
      storage as never,
    );
    const add = jest
      .spyOn(service, 'addFileIfMissing')
      .mockResolvedValue({ entry: { id: 'x' } as never, created: true });
    await service.storeFolderFile(
      { id: 'f', s3Prefix: 'image-drive/A1/' },
      '1.jpg',
      Buffer.from('abc'),
      'image/jpeg',
      10,
      new Date(OLD),
    );
    expect(add).toHaveBeenCalledWith(
      'f',
      {
        filename: '1.jpg',
        s3Key: 'image-drive/A1/1.jpg',
        cdnUrl: 'https://cdn/image-drive/A1/1.jpg',
        mimeType: 'image/jpeg',
        fileSizeBytes: 3,
      },
      new Date(OLD),
    );
    expect(storage.queueDriveVariantGeneration).toHaveBeenCalledWith(
      'x',
      'image-drive/A1/1.jpg',
      10,
    );
  });
});

describe('GoogleDriveClient', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const key = JSON.stringify({
    client_email: 'sync@example.iam.gserviceaccount.com',
    private_key: privateKey,
  });
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it('reads the key as JSON or base64 and never echoes a bad one', () => {
    const email = 'sync@example.iam.gserviceaccount.com';
    expect(parseServiceAccountKey(key)?.client_email).toBe(email);
    expect(
      parseServiceAccountKey(Buffer.from(key).toString('base64'))?.client_email,
    ).toBe(email);
    expect(parseServiceAccountKey('  ')).toBeNull();
    expect(() => parseServiceAccountKey('{secret-stuff')).toThrow(
      /^(?!.*secret-stuff)/,
    );
  });

  it('signs in with a valid JWT once and follows every page', async () => {
    const calls: string[] = [];
    global.fetch = jest.fn((url: string, init: RequestInit) => {
      calls.push(url);
      if (url.includes('oauth2')) {
        const jwt = (init.body as URLSearchParams).get('assertion')!;
        const [head, body, signature] = jwt.split('.');
        expect(
          createVerify('RSA-SHA256')
            .update(`${head}.${body}`)
            .verify(publicKey, signature, 'base64url'),
        ).toBe(true);
        return Promise.resolve(
          Response.json({ access_token: 'T', expires_in: 3600 }),
        );
      }
      return Promise.resolve(
        Response.json(
          url.includes('pageToken=2')
            ? { files: [{ id: 'b' }] }
            : { files: [{ id: 'a' }], nextPageToken: '2' },
        ),
      );
    }) as never;
    const client = new GoogleDriveClient({
      get: () => key,
    } as unknown as ConfigService);
    expect((await client.list('trashed = false')).map((f) => f.id)).toEqual([
      'a',
      'b',
    ]);
    expect(calls.filter((u) => u.includes('oauth2'))).toHaveLength(1);
  });
});

describe('planRenames', () => {
  const record = (
    id: string,
    partNumber: string,
    assetId: string | null = id,
  ) => ({
    id,
    partNumber,
    assetId,
  });

  it('follows the folder name in Drive, ignoring case', () => {
    const plan = planRenames(
      root,
      folders,
      [
        img('a', '1.jpg', 'p1'),
        img('b', '2.jpg', 'p1angles'),
        img('c', '3.jpg', 'p1'),
      ],
      [
        record('a', '8KO864376'),
        record('b', '8KO864376'),
        record('c', '8k0864376'),
      ],
    );
    expect(plan.files.map((f) => [f.fileId, f.from, f.to])).toEqual([
      ['a', '8KO864376', '8K0864376'],
      ['b', '8KO864376', '8K0864376'],
    ]);
    expect(plan.renames).toBe(1);
  });

  it('leaves a file that is not listed, or is no longer in a part folder', () => {
    const plan = planRenames(
      root,
      folders,
      [img('date', '1.jpg', 'd18'), img('out', '1.jpg', 'other')],
      [record('date', '111'), record('out', '222'), record('gone', '333')],
    );
    expect(plan.files).toEqual([]);
  });

  it('does not choose between two Drive copies of one photo', () => {
    const plan = planRenames(
      root,
      folders,
      [img('a', '1.jpg', 'p1')],
      [record('a', '111', 'photo'), record('unlisted', '111', 'photo')],
    );
    expect(plan.files).toEqual([]);
  });

  it('applies nothing when too many folders changed at once', () => {
    const many = Array.from({ length: MAX_RENAMES_PER_RUN + 1 }, (_, i) =>
      String(i),
    );
    const plan = planRenames(
      root,
      folders,
      many.map((id) => img(id, `${id}.jpg`, 'p1')),
      many.map((id) => record(id, `OLD${id}`)),
    );
    expect(plan).toEqual({ files: [], renames: many.length, blocked: true });
  });
});
