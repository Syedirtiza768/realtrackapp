import { PHOTO_DATE } from '../../storage/entities/image-drive-asset.entity.js';
import { studioDayFilter } from './studio-day-filter.js';

const from = '2026-11-30T19:00:00.000Z';
const to = '2026-12-31T19:00:00.000Z';

describe('studioDayFilter', () => {
  it('filters nothing without dates', () => {
    expect(studioDayFilter(undefined, undefined)).toBeNull();
  });

  it('uses the day Image Drive shows, first day included', () => {
    const filter = studioDayFilter(from, to);
    expect(filter?.sql).toContain(`${PHOTO_DATE} >= :studioFrom`);
    expect(filter?.sql).toContain(`${PHOTO_DATE} < :studioTo`);
    expect(filter?.params).toEqual({ studioFrom: from, studioTo: to });
  });

  it('takes one side only', () => {
    expect(studioDayFilter(from, undefined)?.sql).not.toContain(':studioTo');
    expect(studioDayFilter(undefined, to)?.params).toEqual({ studioTo: to });
  });
});
