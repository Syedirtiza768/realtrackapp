import { DataSource, QueryRunner } from 'typeorm';
import { ImageDriveAsset } from './entities/image-drive-asset.entity.js';
import { ImageDriveFolder } from './entities/image-drive-folder.entity.js';
import { ImageDriveService } from './image-drive.service.js';
import { StorageService } from './storage.service.js';

/**
 * Runs search() through TypeORM's real query builder; only the database is
 * faked. A mocked query builder would accept any orderBy and hide the fault:
 * with a join plus skip/take TypeORM looks the sort column up by property name
 * and throws on a database column name.
 */
describe('ImageDriveService.search', () => {
  const ASSET_ID = '11111111-1111-4111-8111-111111111111';
  const FOLDER_ID = '22222222-2222-4222-8222-222222222222';

  let sql: string[];
  let service: ImageDriveService;

  beforeEach(async () => {
    const dataSource = new DataSource({
      type: 'postgres',
      entities: [ImageDriveAsset, ImageDriveFolder],
    });
    // Entity metadata only; initialize() would open a connection.
    await (
      dataSource as unknown as { buildMetadatas(): Promise<void> }
    ).buildMetadatas();

    sql = [];
    const rowsFor = (text: string): Record<string, unknown>[] => {
      if (text.includes('COUNT(')) return [{ cnt: '51' }];
      if (text.includes('SELECT DISTINCT')) return [{ ids_a_id: ASSET_ID }];
      return [
        {
          a_id: ASSET_ID,
          a_folder_id: FOLDER_ID,
          a_filename: 'front.jpg',
          a_file_size_bytes: '10',
          f_id: FOLDER_ID,
          f_name: 'LR-123 456',
        },
      ];
    };
    const query = (text: string): Promise<unknown> => {
      sql.push(text);
      // TypeORM asks for a structured result here and reads `records`.
      return Promise.resolve({ records: rowsFor(text) });
    };
    jest.spyOn(dataSource, 'createQueryRunner').mockReturnValue({
      connection: dataSource,
      manager: dataSource.manager,
      query,
      broadcaster: { broadcast: () => Promise.resolve() },
      release: () => Promise.resolve(),
    } as unknown as QueryRunner);

    service = new ImageDriveService(
      dataSource.getRepository(ImageDriveFolder),
      dataSource.getRepository(ImageDriveAsset),
      {} as StorageService,
    );
  });

  it('returns a page of photos with their folder name, newest first', async () => {
    const result = await service.search('LR-123 456', 2, 50);

    expect(result).toMatchObject({ total: 51, page: 2, totalPages: 2 });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      id: ASSET_ID,
      filename: 'front.jpg',
      folderName: 'LR-123 456',
    });

    const pageQuery = sql.find((text) => text.includes('SELECT DISTINCT'));
    expect(pageQuery).toMatch(/ORDER BY .*a_created_at" DESC/);
    expect(pageQuery).toMatch(/LIMIT 50 OFFSET 50/);
  });
});
