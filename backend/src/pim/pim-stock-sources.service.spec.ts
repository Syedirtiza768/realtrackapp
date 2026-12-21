import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  cleanStockName,
  PimStockSourcesService,
} from './pim-stock-sources.service.js';

/** A database whose transaction runs the callback against one scripted query function. */
function fakeDb(query: jest.Mock) {
  return {
    query,
    transaction: (run: (m: { query: jest.Mock }) => unknown) =>
      run({ query }),
  };
}
const pim = {
  filterClause: jest.fn(),
  clearCaches: jest.fn(),
};
const service = (query: jest.Mock) =>
  new PimStockSourcesService(fakeDb(query) as never, pim as never);

describe('cleanStockName', () => {
  it('trims and collapses spaces', () => {
    expect(cleanStockName('  Copart   Salvage ', 40, 'vendor')).toBe(
      'Copart Salvage',
    );
  });
  it('rejects empty, reserved and over-long names', () => {
    expect(() => cleanStockName('   ', 40, 'source')).toThrow(
      BadRequestException,
    );
    expect(() => cleanStockName('(none)', 40, 'source')).toThrow(/reserved/);
    expect(() => cleanStockName('x'.repeat(41), 40, 'source')).toThrow(
      /at most 40/,
    );
  });
});

describe('PimStockSourcesService', () => {
  beforeEach(() => jest.clearAllMocks());

  it('lists every source with vendor and product counts', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([
        { id: 1, name: 'New vendor', locked: true },
        { id: 2, name: 'Used vendor', locked: true },
      ])
      .mockResolvedValueOnce([{ id: 7, source_id: 1, name: 'FEBEST' }])
      .mockResolvedValueOnce([
        { source: 'New vendor', vendor: 'FEBEST', n: 5 },
        { source: 'New vendor', vendor: null, n: 3 },
      ]);
    expect(await service(query).list()).toEqual([
      {
        id: 1,
        name: 'New vendor',
        locked: true,
        products: 8,
        noVendor: 3,
        vendors: [{ id: 7, name: 'FEBEST', products: 5 }],
      },
      {
        id: 2,
        name: 'Used vendor',
        locked: true,
        products: 0,
        noVendor: 0,
        vendors: [],
      },
    ]);
  });

  it('will not rename or delete a built-in source', async () => {
    const query = jest
      .fn()
      .mockResolvedValue([{ name: 'New vendor', locked: true }]);
    await expect(service(query).renameSource(1, 'Other')).rejects.toThrow(
      /built in/,
    );
    await expect(service(query).deleteSource(1)).rejects.toThrow(/built in/);
  });

  it('refuses to delete a source or vendor that products still use', async () => {
    const source = jest
      .fn()
      .mockResolvedValueOnce([{ name: 'Wholesale', locked: false }])
      .mockResolvedValueOnce([{ n: 4 }]);
    await expect(service(source).deleteSource(9)).rejects.toThrow(
      ConflictException,
    );
    const vendor = jest
      .fn()
      .mockResolvedValueOnce([{ name: 'Copart', source: 'Used vendor' }])
      .mockResolvedValueOnce([{ n: 2 }]);
    await expect(service(vendor).deleteVendor(3)).rejects.toThrow(
      /still use the vendor/,
    );
  });

  it('renames a vendor and moves its products with it', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([
        { name: 'Copart', source_id: 2, source: 'Used vendor' },
      ])
      .mockResolvedValueOnce([]) // no clash
      .mockResolvedValueOnce([]) // vendor row update
      .mockResolvedValueOnce([]); // products update
    await service(query).renameVendor(3, 'Copart US');
    expect(query.mock.calls[3][0]).toMatch(/UPDATE pim_products SET stock_vendor/);
    expect(query.mock.calls[3][1]).toEqual(['Copart US', 'Used vendor', 'Copart']);
    expect(pim.clearCaches).toHaveBeenCalled();
  });

  describe('assign', () => {
    it('needs ids or filters, not both and not neither', async () => {
      const s = service(jest.fn());
      await expect(s.assign({ source: 'New vendor' })).rejects.toThrow(
        /either the ticked product ids or the filters/,
      );
      await expect(
        s.assign({ ids: ['1'], filters: { brand: 'X' }, source: 'New vendor' }),
      ).rejects.toThrow(/either/);
    });

    it('refuses a vendor without a source and a missing source value', async () => {
      const s = service(jest.fn());
      await expect(
        s.assign({ ids: ['1'], source: null, vendor: 'Copart' }),
      ).rejects.toThrow(/source before a vendor/);
      await expect(s.assign({ ids: ['1'] })).rejects.toThrow(/null to clear/);
    });

    it('creates a new vendor under the source and updates the ticked ids', async () => {
      const query = jest
        .fn()
        .mockResolvedValueOnce([{ id: 2, name: 'Used vendor' }]) // source
        .mockResolvedValueOnce([]) // no such vendor
        .mockResolvedValueOnce([{ id: 11 }]) // vendor insert
        .mockResolvedValueOnce([{ n: 2 }]); // update
      const out = await service(query).assign({
        ids: ['5', '6'],
        source: 'used vendor',
        vendor: ' Copart ',
      });
      expect(out).toEqual({ updated: 2, source: 'Used vendor', vendor: 'Copart' });
      expect(query.mock.calls[2][1]).toEqual([2, 'Copart']);
      expect(query.mock.calls[3][1]).toEqual(['Used vendor', 'Copart', ['5', '6']]);
    });

    it('rejects an unknown source', async () => {
      const query = jest.fn().mockResolvedValueOnce([]);
      await expect(
        service(query).assign({ ids: ['1'], source: 'Nowhere' }),
      ).rejects.toThrow(/no source "Nowhere"/);
    });

    it('clears source and vendor with null', async () => {
      const query = jest.fn().mockResolvedValueOnce([{ n: 1 }]);
      const out = await service(query).assign({ ids: ['1'], source: null });
      expect(out).toEqual({ updated: 1, source: null, vendor: null });
      expect(query.mock.calls[0][1]).toEqual([null, null, ['1']]);
    });

    it('rewrites a filtered set only when the count still matches', async () => {
      pim.filterClause.mockReturnValue({
        sql: 'WHERE p.brand = $1',
        params: ['FEBEST'],
      });
      const mismatch = jest
        .fn()
        .mockResolvedValueOnce([{ id: 1, name: 'New vendor' }])
        .mockResolvedValueOnce([{ n: 120 }]);
      await expect(
        service(mismatch).assign({
          filters: { brand: 'FEBEST' },
          expectedCount: 100,
          source: 'New vendor',
        }),
      ).rejects.toThrow(/now match 120 products, not the 100/);

      const ok = jest
        .fn()
        .mockResolvedValueOnce([{ id: 1, name: 'New vendor' }])
        .mockResolvedValueOnce([{ n: 100 }])
        .mockResolvedValueOnce([{ n: 100 }]);
      const out = await service(ok).assign({
        filters: { brand: 'FEBEST' },
        expectedCount: 100,
        source: 'New vendor',
      });
      expect(out.updated).toBe(100);
      expect(ok.mock.calls[2][1]).toEqual(['FEBEST', 'New vendor', null]);
      expect(ok.mock.calls[2][0]).toMatch(/stock_source = \$2, stock_vendor = \$3/);
    });

    it('will not assign a whole result set from empty filters', async () => {
      pim.filterClause.mockReturnValue({ sql: '', params: [] });
      const query = jest
        .fn()
        .mockResolvedValueOnce([{ id: 1, name: 'New vendor' }]);
      await expect(
        service(query).assign({
          filters: { inStock: false },
          expectedCount: 1,
          source: 'New vendor',
        }),
      ).rejects.toThrow(/at least one filter/);
    });
  });
});
