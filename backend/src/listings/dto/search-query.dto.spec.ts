import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { SearchQueryDto } from './search-query.dto';

async function errorsFor(input: Record<string, unknown>): Promise<string[]> {
  const dto = plainToInstance(SearchQueryDto, input);
  const errors = await validate(dto);
  return errors.map((e) => e.property);
}

describe('SearchQueryDto', () => {
  it('accepts a vertical string and leaves it optional', async () => {
    expect(await errorsFor({ vertical: 'automotive' })).toEqual([]);
    expect(await errorsFor({})).toEqual([]);
  });

  it('accepts the Intake filters and sorts (slice 3f)', async () => {
    expect(
      await errorsFor({
        origin: 'add_part',
        missingPhotos: '1',
        minWeight: '0.5',
        maxWeight: '4',
        enrichment: 'failed,needs_review',
        include: 'intake',
        sort: 'enrichment_desc',
      }),
    ).toEqual([]);
    expect(await errorsFor({ origin: 'manual' })).toEqual(['origin']);
    expect(await errorsFor({ enrichment: 'failed,; DROP' })).toEqual([
      'enrichment',
    ]);
    expect(await errorsFor({ include: 'everything' })).toEqual(['include']);
    expect(await errorsFor({ missingPhotos: '0' })).toEqual(['missingPhotos']);
  });

  it('accepts an ISO published-date range and rejects other text', async () => {
    expect(
      await errorsFor({
        publishedFrom: '2026-12-25T19:00:00.000Z',
        publishedTo: '2026-12-26T19:00:00.000Z',
      }),
    ).toEqual([]);
    expect(await errorsFor({ publishedFrom: 'today' })).toEqual([
      'publishedFrom',
    ]);
  });

  it('still validates sort against its allow-list', async () => {
    expect(await errorsFor({ sort: 'price_asc' })).toEqual([]);
    expect(await errorsFor({ sort: 'not_a_sort' })).toEqual(['sort']);
  });
});
