import { BadRequestException } from '@nestjs/common';
import { PHOTO_DATE } from '../storage/entities/image-drive-asset.entity.js';
import { GoogleDriveSyncService } from './google-drive-sync.service.js';
import { SUMMARY_BY_DAY_SQL, SUMMARY_FOLDERS_SQL, summaryRange } from './google-drive-sync.summary.js';

const query = { from: '2026-12-27T19:00:00Z', to: '2026-12-28T19:00:00Z' };

describe('Google Drive sync summary', () => {
  it('takes a range and a time zone', () => {
    expect(summaryRange({ ...query, tz: 'Asia/Karachi' })).toEqual({
      from: new Date(query.from),
      to: new Date(query.to),
      tz: 'Asia/Karachi',
    });
    expect(summaryRange(query).tz).toBe('UTC');
  });

  it('refuses an empty or reversed range and an unknown time zone', () => {
    expect(() => summaryRange({ from: query.to, to: query.from })).toThrow(
      BadRequestException,
    );
    expect(() => summaryRange({ ...query, tz: 'Mars/Olympus' })).toThrow(
      BadRequestException,
    );
  });

  it('dates a photo by its day folder, not by its sync record', () => {
    for (const sql of [SUMMARY_BY_DAY_SQL, SUMMARY_FOLDERS_SQL]) {
      expect(sql).toContain(`${PHOTO_DATE} >= $1`);
      expect(sql).not.toContain('updated_at');
    }
  });

  it('reads O as 0 and I as 1 in part numbers, on both sides', () => {
    expect(SUMMARY_FOLDERS_SQL.match(/'oi', '01'/g)).toHaveLength(2);
  });

  it('separates the totals from the days and counts the folders', async () => {
    const day = { day: '2026-12-28', shift: 'MORNING SHIFT' };
    const files = {
      query: jest
        .fn()
        .mockResolvedValueOnce([
          { day: null, shift: null, photos: 5, parts: 3 },
          { ...day, photos: 5, parts: 3 },
        ])
        .mockResolvedValueOnce([
          { id: 'a', inCatalogue: true, waitingForSheet: true },
          { id: 'b', inCatalogue: false, waitingForSheet: true },
          { id: 'c', inCatalogue: false, waitingForSheet: false },
        ]),
    };
    const service = new GoogleDriveSyncService(
      files as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(service.summary(summaryRange(query))).resolves.toEqual({
      photos: 5,
      parts: 3,
      inCatalogue: 1,
      notInCatalogue: 2,
      waitingForSheet: 2,
      byDay: [{ ...day, photos: 5, parts: 3 }],
      folderIds: ['a', 'b', 'c'],
    });
  });
});
