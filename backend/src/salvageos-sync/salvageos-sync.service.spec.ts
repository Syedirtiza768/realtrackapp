import { jest } from '@jest/globals';
import {
  buildProduct,
  matchPolicies,
  type SalvageosSourceRow,
} from './salvageos-payload.js';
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
  shipping_profile: 'BLAP shipping policy 3 KG - (ID: 318507418021)',
  return_profile: 'bl auto return  policy 1',
  payment_profile: 'eBay Managed Payments (247702261025)',
  source_updated_at: '2026-12-23 10:00:00+00',
  status: null,
  payload_hash: null,
  ...over,
});

const POLICIES = {
  shipping_policy: [
    'BLAP shipping policy 3 KG',
    'BLAP shipping policy 3 KG Copy',
    'Local Pickup (267658409019)',
  ],
  return_policy: ['BL Auto Return policy 1'],
  payment_policy: ['BL Auto Payment Policy 1'],
};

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
    policies: jest.fn(async () => POLICIES),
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

  it('sends every item specific of the catalogue, newer than those of PIM', () => {
    const product = buildProduct(
      row({
        specifics: { Colour: 'Black', Finish: 'Matte' },
        item_specifics: {
          Colour: ['Silver'],
          Fitment: ['Direct'],
          Brand: ['x'],
        },
      }) as unknown as SalvageosSourceRow,
      'https://app.example/serve/',
    );
    const value = (name: string) =>
      (product.item_specifics as Array<{ name: string; value: unknown }>)
        .filter((s) => s.name === name)
        .map((s) => s.value);
    expect(value('Colour')).toEqual(['Silver']);
    expect(value('Finish')).toEqual(['Matte']);
    expect(value('Fitment')).toEqual(['Direct']);
    expect(value('Brand')).toEqual(['Audi']);
  });

  it('names policies as Salvage OS lists them, and leaves out others', () => {
    const match = (over: Record<string, unknown>) =>
      matchPolicies(row(over) as unknown as SalvageosSourceRow, POLICIES);
    expect(match({})).toEqual({
      matched: {
        shipping_policy: 'BLAP shipping policy 3 KG',
        return_policy: 'BL Auto Return policy 1',
      },
      unknown: ['payment_policy "eBay Managed Payments (247702261025)"'],
    });
    // The number in brackets is part of eBay's own name here.
    expect(
      match({
        shipping_profile: 'Local Pickup (267658409019)',
        return_profile: null,
        payment_profile: ' ',
      }),
    ).toEqual({
      matched: { shipping_policy: 'Local Pickup (267658409019)' },
      unknown: [],
    });
  });

  it('sends the chosen substitute for a policy Salvage OS lacks', () => {
    const product = row({
      payment_profile: 'Salvage Auto Parts payment Policy - (ID: 123)',
    }) as unknown as SalvageosSourceRow;
    expect(matchPolicies(product, POLICIES)).toMatchObject({
      matched: { payment_policy: 'BL Auto Payment Policy 1' },
      unknown: [],
    });
    // Its own name wins once Salvage OS lists it.
    const own = 'Salvage Auto Parts payment Policy';
    expect(
      matchPolicies(product, { ...POLICIES, payment_policy: [own] }).matched
        .payment_policy,
    ).toBe(own);
  });

  it('sends the policy names with the product', async () => {
    const { service, client } = setup([row()]);
    await service.run();
    const sent = client.send.mock.calls[0][0][0];
    expect(sent).toMatchObject({
      shipping_policy: 'BLAP shipping policy 3 KG',
      return_policy: 'BL Auto Return policy 1',
    });
    expect(sent).not.toHaveProperty('payment_policy');
  });

  it('sends and records nothing when the policy list cannot be read', async () => {
    const { service, client, saved } = setup([row()]);
    client.policies.mockRejectedValueOnce(new Error('down'));
    await expect(service.run()).rejects.toThrow('down');
    expect(client.send).not.toHaveBeenCalled();
    expect(saved).toHaveLength(0);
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
