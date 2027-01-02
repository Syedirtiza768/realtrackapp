import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import type { EbayTaxonomyApiService } from '../channels/ebay/ebay-taxonomy-api.service.js';
import type { AnthropicService } from '../common/anthropic/anthropic.service.js';
import type { StorageService } from '../storage/storage.service.js';
import { StickerPhotosService } from '../storage/sticker-photos.service.js';
import { FolderStickersService } from './folder-stickers.service.js';
import { PhotoDraftsService } from './photo-drafts.service.js';
import type { PhotoFacts } from './photo-facts.js';
import type { PhotoListingsService } from './photo-listings.service.js';
import type { SheetDraft } from './sheet-draft.js';

// Disposable PostgreSQL with the repository's migrations applied (docs/operations/TESTING.md).
const url = process.env.PIM_IT_DATABASE_URL;
const suite = url ? describe : describe.skip;

const facts = (sku: string) =>
  [{ sku, photoIds: [] }] as unknown as PhotoFacts[];
const rows = (sku: string) =>
  [
    { item: { sku, photoIds: [] }, checks: [], market: [] },
  ] as unknown as SheetDraft[];

suite('The queue of the photo reader with PostgreSQL', () => {
  let db: DataSource;
  let folders: FolderStickersService;
  let folder: string;
  let name: string;

  const photo = async (at: string) => {
    const id = randomUUID();
    await db.query(
      `INSERT INTO image_drive_assets (id, folder_id, filename, s3_key, cdn_url, created_at)
       VALUES ($1::uuid, $2, $1::text || '.jpg', $1::text, '', $3)`,
      [id, folder, at],
    );
    return id;
  };
  /** What "Download pipeline sheet" does for this folder. */
  const ask = () =>
    folders.want({ q: name, from: '2026-03-01', to: '2026-03-03' });
  const claim = async (lookups = true) =>
    (await folders.claimWork(1000, lookups)).find((f) => f.id === folder);
  const ids = (work?: { photos: Array<{ id: string }> }) =>
    work?.photos.map((p) => p.id);
  const row = async () =>
    (
      await db.query<
        Array<{
          wanted: string[];
          drafts: SheetDraft[];
          drafted_at: Date | null;
          claimed_at: Date | null;
        }>
      >(
        `SELECT wanted, drafts, drafted_at, claimed_at FROM photo_folder_stickers WHERE folder_id = $1`,
        [folder],
      )
    )[0];
  /** An uploaded sheet made a listing of the folder. */
  const listed = (at: string, photoIds: string[] = []) =>
    db.query(
      `WITH j AS (INSERT INTO photo_listing_jobs (folder_id, status) VALUES ($1, 'done') RETURNING id)
       INSERT INTO photo_listing_items (job_id, outcome, created_at, data)
       SELECT id, 'created', $2, $3::jsonb FROM j`,
      [folder, at, JSON.stringify({ item: { photoIds, partName: 'Mirror' } })],
    );

  beforeAll(async () => {
    db = await new DataSource({
      type: 'postgres',
      url,
      poolSize: 1,
    }).initialize();
    folders = new FolderStickersService(db, new StickerPhotosService(db));
  });
  beforeEach(async () => {
    folder = randomUUID();
    name = `reader${folder.replaceAll('-', '')}`;
    await db.query(
      `INSERT INTO image_drive_folders (id, name, name_normalized, s3_prefix, file_count)
       VALUES ($1, $2, $2, $2, 1)`,
      [folder, name],
    );
  });
  afterEach(() =>
    db.query(`DELETE FROM image_drive_folders WHERE id = $1`, [folder]),
  );
  afterAll(() => db?.destroy());

  it('lets go of a folder that a sheet processed before it was read', async () => {
    const only = await photo('2026-03-01T10:00:00Z');
    await ask();
    await listed('2026-03-01T12:00:00Z', [only]);

    const create = jest.fn();
    const reader = new PhotoDraftsService(
      {
        get: (_key: string, standard?: unknown) => standard,
      } as unknown as ConfigService,
      folders,
      {
        canSearch: () => Promise.resolve(true),
      } as unknown as PhotoListingsService,
      { isConfigured: () => true, create } as unknown as AnthropicService,
      {} as StorageService,
      {} as EbayTaxonomyApiService,
    );
    // A second service, so that a folder claimed without end does not hang the test.
    const queue = new FolderStickersService(db, new StickerPhotosService(db));
    let claims = 0;
    const spy = jest
      .spyOn(folders, 'claimWork')
      .mockImplementation(async (limit, lookups) => {
        const work = await queue.claimWork(limit, lookups);
        const own = work.some((f) => f.id === folder);
        return own && ++claims > 3 ? [] : work;
      });
    await (reader as unknown as { reader(): Promise<void> }).reader();
    spy.mockRestore();

    expect(claims).toBe(1);
    expect(create).not.toHaveBeenCalled();
    expect(await row()).toMatchObject({ wanted: [], claimed_at: null });
  });

  it('keeps photos that were asked for while the folder was being read', async () => {
    const first = await photo('2026-03-01T10:00:00Z');
    await ask();
    expect(ids(await claim())).toEqual([first]);

    const second = await photo('2026-03-01T11:00:00Z');
    await ask();
    await folders.saveFacts(folder, [first], facts('BU1-1'));
    await folders.finish(folder, rows('BU1-1'));

    expect((await row()).wanted).toEqual([second]);
    expect(ids(await claim())).toEqual([second]);
    await folders.saveFacts(folder, [second], facts('BU1-1'));
    await folders.finish(folder, rows('BU1-1'));
    expect(await claim()).toBeUndefined();
  });

  it('forgets photos that were deleted or moved to another folder', async () => {
    const other = randomUUID();
    await db.query(
      `INSERT INTO image_drive_folders (id, name, name_normalized, s3_prefix) VALUES ($1::uuid, $1::text, $1::text, $1::text)`,
      [other],
    );
    const deleted = await photo('2026-03-01T10:00:00Z');
    const moved = await photo('2026-03-01T10:01:00Z');
    await ask();
    await db.query(
      `UPDATE image_drive_assets SET deleted_at = now() WHERE id = $1`,
      [deleted],
    );
    await db.query(
      `UPDATE image_drive_assets SET folder_id = $2 WHERE id = $1`,
      [moved, other],
    );

    expect(ids(await claim())).toEqual([]);
    await folders.finish(folder, []);
    expect(await claim()).toBeUndefined();
    await db.query(`DELETE FROM image_drive_folders WHERE id = $1`, [other]);
  });

  it('does not replace rows on record with an empty list', async () => {
    await photo('2026-03-01T10:00:00Z');
    await ask();
    await db.query(
      `UPDATE photo_folder_stickers SET drafts = $2 WHERE folder_id = $1`,
      [folder, JSON.stringify(rows('BU1-1'))],
    );
    await claim();
    await folders.finish(folder, []);
    expect((await row()).drafts).toEqual(rows('BU1-1'));

    await folders.finish(folder, rows('BU1-2'));
    expect((await row()).drafts).toEqual(rows('BU1-2'));
  });

  it('waits for the eBay lookup only when there are new facts', async () => {
    const first = await photo('2026-03-01T10:00:00Z');
    await ask();
    await claim(false);
    await folders.saveFacts(folder, [first], facts('BU1-1'));
    await folders.finish(folder, null);
    expect(await claim(false)).toBeUndefined();
    expect(ids(await claim(true))).toEqual([]);
    await folders.finish(folder, rows('BU1-1'));

    // Asked for again, then processed from a sheet; eBay cannot be asked today.
    const later = await photo('2026-03-01T11:00:00Z');
    await ask();
    await listed('2026-03-01T12:00:00Z', [later]);
    expect(ids(await claim(false))).toEqual([]);
    await folders.finish(folder, null);
    expect(await claim(true)).toBeUndefined();
    expect((await row()).drafted_at).not.toBeNull();
  });

  it('reads an older unit after a listing was made of a newer one', async () => {
    const older = await photo('2026-03-01T10:00:00Z');
    const newer = await photo('2026-03-02T10:00:00Z');
    const same = await photo('2026-03-02T10:01:00Z');
    await listed('2026-03-02T12:00:00Z', [newer]);
    await ask();
    const work = await claim();
    expect(ids(work)).toEqual([older]);
    expect(work!.photos[0].day).toBe('2026-03-01');
    await folders.saveFacts(folder, [older], facts('BU1-1'));
    await folders.finish(folder, rows('BU1-1'));
    await ask();
    expect(await claim()).toBeUndefined();
    expect(same).toBeDefined();
  });

  it('hands out again what one reading left out', async () => {
    const first = await photo('2026-03-01T10:00:00Z');
    const second = await photo('2026-03-02T10:00:00Z');
    await ask();
    expect(ids(await claim())).toEqual([first, second]);
    await folders.saveFacts(folder, [second], facts('BU1-2'));
    await folders.finish(folder, rows('BU1-2'));
    expect(ids(await claim())).toEqual([first]);
  });
});
