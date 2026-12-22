import { jest } from '@jest/globals';
import { buildProduct, type SalvageosSourceRow } from './salvageos-payload.js';
import { SalvageosSyncService } from './salvageos-sync.service.js';

const row = (over: Record<string, unknown> = {}) => ({
  sku: 'A1',
  title: 'Audi A4 lamp',
  description: 'Used lamp',
  brand: 'Audi',
  mpn: '8K0',
  part_type: 'Lamp',
  placement: null,
  material: null,
  features: null,
  country_of_origin: null,
  oem_part_number: null,
  price: '12.50',
  quantity: 1,
  condition_id: '3000',
  condition_label: null,
  category_id: '33710',
  category_name: null,
  image_urls: [
    'https://solarrisebackupbucket-1.s3.amazonaws.com/a.webp',
    'not a url',
  ],
  weight: null,
  donor_make: null,
  fitment_rows: [
    { Make: 'Audi', Model: 'A4', Year: '2005', MvlStatus: 'valid' },
    { make: 'Audi', model: 'A4', year: '2005' },
    { make: 'Audi', model: 'A6', validationStatus: 'invalid' },
  ],
  fitment_data: null,
  car_make: null,
  specifics: { Colour: ['Black', 'Grey'], Brand: 'old' },
  source_updated_at: '2026-12-23 10:00:00+00',
  status: null,
  payload_hash: null,
  ...over,
});

/* eslint-disable @typescript-eslint/require-await -- async stubs */
function setup(rows: unknown[], theirs: Record<string, unknown> = {}) {
  const saved: unknown[][] = [];
  const db = {
    query: jest.fn(async (sql: string, params: unknown[]) => {
      if (sql.includes('INSERT INTO salvageos_sync')) saved.push(params);
      return sql.includes('WITH c AS') ? rows : [];
    }),
  };
  const client = {
    configured: () => true,
    find: jest.fn(async (sku: string) => theirs[sku] ?? null),
    send: jest.fn(async (products: Array<{ sku: string }>) =>
      products.map((p) => ({ sku: p.sku, status: 'created' as const })),
    ),
  };
  const service = new SalvageosSyncService(
    db as never,
    { get: (_: string, fallback: string) => fallback } as never,
    client as never,
    {} as never,
  );
  return { service, client, saved };
}

describe('Salvage OS product sync', () => {
  it('builds the product the API expects', () => {
    const product = buildProduct(
      row() as unknown as SalvageosSourceRow,
      'https://app.example/serve/',
    );
    expect(product.images).toHaveLength(1);
    expect(String((product.images as string[])[0])).toMatch(
      /^https:\/\/app\.example\/serve\//,
    );
    expect(product.item_compatibility).toEqual([
      { make: 'Audi', model: 'A4', year: '2005' },
    ]);
    expect(product.item_specifics).toContainEqual({
      name: 'Brand',
      value: 'Audi',
    });
    expect(product).toMatchObject({
      car_make: 'Audi',
      condition: 'Used',
      condition_id: 3000,
      price: 12.5,
      currency: 'USD',
    });
    expect(product).not.toHaveProperty('weight');
  });

  it('sends a new SKU, and leaves one Salvage OS already had', async () => {
    const { service, client, saved } = setup(
      [row(), row({ sku: 'B2' }), row({ sku: 'C3' })],
      {
        B2: { enrichment_source: 'salvage' },
        C3: { enrichment_source: 'irtza' },
      },
    );
    await expect(service.run()).resolves.toMatchObject({ sent: 2, exists: 1 });
    expect(client.send.mock.calls[0][0].map((p) => p.sku)).toEqual([
      'A1',
      'C3',
    ]);
    expect(saved.find((s) => s[0] === 'B2')?.[1]).toBe('exists');
  });

  it('sends a changed product again, and not an unchanged one', async () => {
    const first = setup([row()]);
    await first.service.run();
    const hash = first.saved[0][2];

    const same = setup([row({ status: 'sent', payload_hash: hash })]);
    await expect(same.service.run()).resolves.toMatchObject({ unchanged: 1 });
    expect(same.client.send).not.toHaveBeenCalled();

    const changed = setup([
      row({ status: 'sent', payload_hash: hash, price: '20' }),
    ]);
    await expect(changed.service.run()).resolves.toMatchObject({ sent: 1 });
    expect(changed.client.find).not.toHaveBeenCalled();
  });
});
