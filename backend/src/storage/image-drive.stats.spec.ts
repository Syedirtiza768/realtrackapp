import { ImageDriveService } from './image-drive.service.js';

describe('ImageDriveService.getStats', () => {
  it('counts files and adds up their size in one read', async () => {
    const getRawOne = jest.fn(() =>
      Promise.resolve({ files: '74729', bytes: '23231461886' }),
    );
    const builder = { select: jest.fn(), addSelect: jest.fn(), getRawOne };
    builder.select.mockReturnValue(builder);
    builder.addSelect.mockReturnValue(builder);
    const stats = await new ImageDriveService(
      { count: () => Promise.resolve(7613) } as never,
      { createQueryBuilder: () => builder } as never,
      {} as never,
    ).getStats();

    expect(stats).toEqual({
      totalFolders: 7613,
      totalFiles: 74729,
      totalSizeBytes: 23231461886,
    });
    expect(getRawOne).toHaveBeenCalledTimes(1);
  });
});
