import { FashionBatchPublishService } from './fashion-batch-publish.service.js';
import type { EbayLocation } from '../channels/ebay/ebay-api.types.js';

/** ensureStudioLocation: items can be anywhere; a store lacking the location gets a copy. */
const loc = (key: string, status: 'ENABLED' | 'DISABLED' = 'ENABLED'): EbayLocation => ({
  merchantLocationKey: key,
  name: key === 'KARACHI_PK' ? 'Karachi Pakistan' : '',
  location: { address: { city: 'Karachi', country: 'PK' } },
  locationTypes: ['WAREHOUSE'],
  merchantLocationStatus: status,
});

function service(onEbay: Record<string, EbayLocation[]>) {
  const created: Array<{ storeId: string; key: string; body: unknown }> = [];
  const svc = Object.create(FashionBatchPublishService.prototype) as FashionBatchPublishService & Record<string, unknown>;
  Object.assign(svc, {
    locationCache: new Map(),
    logger: { log: () => undefined },
    verticals: { getStoreConfig: () => ({ enabledVerticals: ['fashion'] }) },
    db: {
      getRepository: () => ({
        find: async () => Object.keys(onEbay).map((storeId) => ({ id: `acc-${storeId}`, primaryStoreId: storeId, primaryStore: { storeName: storeId } })),
      }),
    },
    inventoryApi: {
      getLocations: async (storeId: string) => ({ locations: onEbay[storeId] ?? [], total: (onEbay[storeId] ?? []).length }),
      createLocation: async (storeId: string, key: string, body: unknown) => {
        created.push({ storeId, key, body });
        onEbay[storeId] = [...(onEbay[storeId] ?? []), loc(key)];
      },
    },
  });
  const ensure = (storeId: string, key: string, write: boolean) =>
    (svc as unknown as { ensureStudioLocation: (s: string, k: string, o: string, w: boolean) => Promise<void> }).ensureStudioLocation(storeId, key, 'org', write);
  return { ensure, created };
}

describe('Studio item location', () => {
  it('uses a location the store already has', async () => {
    const { ensure, created } = service({ ah: [loc('KARACHI_PK')], tfs: [loc('AE_Dubai')] });
    await ensure('ah', 'KARACHI_PK', true);
    expect(created).toEqual([]);
  });

  it('copies a location from another Fashion store on a live run', async () => {
    const { ensure, created } = service({ ah: [loc('KARACHI_PK')], tfs: [loc('AE_Dubai')] });
    await ensure('tfs', 'KARACHI_PK', true);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      storeId: 'tfs',
      key: 'KARACHI_PK',
      body: { name: 'Karachi Pakistan', merchantLocationStatus: 'ENABLED', location: { address: { city: 'Karachi', country: 'PK' } } },
    });
  });

  it('never writes to eBay on a check-only run', async () => {
    const { ensure, created } = service({ ah: [loc('KARACHI_PK')], tfs: [] });
    await ensure('tfs', 'KARACHI_PK', false);
    expect(created).toEqual([]);
  });

  it('refuses unknown and disabled locations', async () => {
    const { ensure } = service({ ah: [loc('KARACHI_PK')], tfs: [loc('OLD', 'DISABLED')] });
    await expect(ensure('tfs', 'LAHORE_PK', true)).rejects.toThrow(/not an enabled eBay location of any active Fashion store/);
    await expect(ensure('tfs', 'OLD', true)).rejects.toThrow(/disabled on this store/);
  });
});
