import { DataSource } from 'typeorm';
import { ListingRecord } from './listing-record.entity.js';
import { SearchService } from './search.service.js';
import type { SearchQueryDto } from './dto/search-query.dto.js';

/** Builds real SQL from the entity's metadata; no database is needed. */
class OfflineDataSource extends DataSource {
  async prepare() {
    await this.buildMetadatas();
    return this;
  }
}

const FACETS = [
  'brands',
  'categories',
  'conditions',
  'types',
  'sourceFiles',
  'formats',
  'locations',
  'mpns',
  'makes',
  'models',
  'pipelineJobs',
  'marketplaces',
  'teams',
  'shippingProfiles',
];

describe('SearchService.dynamicFacets', () => {
  let calls: Array<{ sql: string; params: unknown[] }>;
  let organizations: string[];

  const service = async () => {
    const ds = await new OfflineDataSource({
      type: 'postgres',
      entities: [ListingRecord],
    }).prepare();
    const repo = ds.getRepository(ListingRecord);
    calls = [];
    const row = {
      ...Object.fromEntries(FACETS.map((name) => [name, []])),
      totals: { min: 1.5, max: 20, total: 3 },
    };
    const query = (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      return Promise.resolve([row]);
    };
    const manager = {
      query: (sql: string, params?: unknown[]) =>
        sql.startsWith('SET LOCAL') ? Promise.resolve([]) : query(sql, params),
    };
    Object.assign(repo, { query });
    Object.assign(repo.manager, {
      transaction: (work: (m: typeof manager) => unknown) => work(manager),
    });
    organizations = ['org-1'];
    const parts = {
      repo,
      automotiveScope: {
        buildFilter: () =>
          Promise.resolve({
            sql: 'r.organizationId IN (:...automotiveOrganizationIds)',
            params: { automotiveOrganizationIds: organizations },
          }),
      },
      storeAccess: { resolveStoreFilter: () => Promise.resolve(undefined) },
    };
    const built = Object.create(SearchService.prototype) as SearchService;
    const real = new (SearchService as unknown as new () => SearchService)();
    return Object.assign(built, real, parts) as unknown as SearchService;
  };

  /** The part of the statement that fills one facet. */
  const facetSql = (sql: string, name: string) => {
    const end = sql.indexOf(`AS "${name}"`);
    const previous = FACETS[FACETS.indexOf(name) - 1];
    const start = previous
      ? sql.indexOf(`AS "${previous}"`)
      : sql.indexOf('AS MATERIALIZED');
    return sql.slice(start, end);
  };

  it('reads the listings once for every facet', async () => {
    const search = await service();
    const result = await search.dynamicFacets({} as SearchQueryDto);

    expect(calls).toHaveLength(1);
    expect(calls[0].sql.match(/"listing_records"/g)).toHaveLength(1);
    expect(result.totalFiltered).toBe(3);
    expect(result.priceRange).toEqual({ min: 1.5, max: 20 });
  });

  it('applies every filter except the facet’s own', async () => {
    const search = await service();
    await search.dynamicFacets({
      brands: 'Audi,BMW',
      marketplaces: 'US',
      stockLevel: 'in_stock',
    } as SearchQueryDto);
    const { sql, params } = calls[0];

    expect(params).toEqual(expect.arrayContaining(['Audi', 'BMW', 'US']));
    const brands = facetSql(sql, 'brands').split('SELECT COALESCE').pop();
    expect(brands).not.toContain('ok_brand');
    expect(brands).toContain('ok_marketplace');
    const marketplaces = facetSql(sql, 'marketplaces');
    expect(marketplaces).toContain('ok_brand');
    expect(marketplaces).not.toContain('ok_marketplace"');
    const totals = sql.slice(sql.indexOf('row_to_json'));
    for (const key of ['brand', 'marketplace'])
      expect(totals).toContain(`ok_${key}`);
  });

  it('narrows the rows by stock and by filters no facet could skip', async () => {
    const search = await service();
    await search.dynamicFacets({
      brands: 'Audi',
      marketplaces: 'US',
      stockLevel: 'in_stock',
    } as SearchQueryDto);
    const { sql } = calls[0];
    const base = sql.slice(0, sql.indexOf('AS "brands"')).split('WHERE')[1];

    expect(base).toContain('"quantityNum"');
    expect(base).toContain('<= 1');
  });

  it('matches text through the index instead of row by row', async () => {
    const search = await service();
    await search.dynamicFacets({ q: 'brake caliper' } as SearchQueryDto);
    const { sql } = calls[0];

    expect(sql).toContain('FROM listing_records fts');
    expect(sql).not.toMatch(/r\."searchVector" @@/);
  });

  it('shares a result between pages, sorts and simultaneous requests', async () => {
    const search = await service();
    await Promise.all([
      search.dynamicFacets({ limit: 60, offset: 0 } as SearchQueryDto),
      search.dynamicFacets({ limit: 60, offset: 60 } as SearchQueryDto),
    ]);
    await search.dynamicFacets({ sort: 'price_asc' } as SearchQueryDto);

    expect(calls).toHaveLength(1);
  });

  it('never shares a result between different access scopes', async () => {
    const search = await service();
    await search.dynamicFacets({} as SearchQueryDto);
    organizations = ['org-2'];
    await search.dynamicFacets({} as SearchQueryDto);

    expect(calls).toHaveLength(2);
  });
});
