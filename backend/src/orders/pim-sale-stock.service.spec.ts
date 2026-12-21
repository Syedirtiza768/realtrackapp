import { PimSaleStockService } from './pim-sale-stock.service';

function setup(opts: {
  order?: Record<string, unknown> | null;
  lines?: Array<{ id: string; sku: string | null; quantity: number }>;
  products?: Array<{ id: string; sku: string; quantity: number | null }>;
  ledger?: boolean;
  virtualSale?: boolean;
  virtualListing?: boolean;
  deducted?: string[];
}) {
  const writes: Array<{ sql: string; params: unknown[] }> = [];
  const done = new Set(opts.deducted ?? []);
  const q = jest.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('FROM orders o'))
      return opts.order === null
        ? []
        : [
            {
              status: 'pending',
              channel_status: null,
              store_id: 'store-1',
              organization_id: 'org-1',
              ...opts.order,
            },
          ];
    if (sql.includes('FROM order_items')) return opts.lines ?? [];
    if (sql.includes('FROM catalog_products p')) return opts.products ?? [];
    if (sql.includes('FROM inventory_items'))
      return opts.ledger ? [{ one: 1 }] : [];
    if (sql.includes('FROM virtual_store_sales'))
      return opts.virtualSale ? [{ one: 1 }] : [];
    if (sql.includes('FROM virtual_store_listings'))
      return opts.virtualListing ? [{ one: 1 }] : [];
    if (sql.includes('SELECT quantity FROM catalog_products'))
      return [{ quantity: opts.products?.[0]?.quantity ?? 0 }];
    if (sql.includes('INSERT INTO catalog_sale_deductions')) {
      writes.push({ sql, params });
      if (done.has(params[0] as string)) return [];
      done.add(params[0] as string);
      return [{ order_item_id: params[0] }];
    }
    if (sql.includes('UPDATE catalog_products')) {
      writes.push({ sql, params });
      return [];
    }
    return [];
  });
  const db = {
    query: q,
    transaction: jest.fn(async (fn: (m: unknown) => unknown) =>
      fn({ query: q }),
    ),
  };
  return { svc: new PimSaleStockService(db as never), writes };
}

const line = { id: 'l1', sku: 'AB-100', quantity: 1 };
const part = { id: 'p1', sku: 'AB-100', quantity: 1 };

describe('PimSaleStockService', () => {
  it('takes a sold single unit off the shared PIM quantity', async () => {
    const { svc, writes } = setup({ lines: [line], products: [part] });
    expect(await svc.applyOrder('o1')).toBe(1);
    const update = writes.find((w) =>
      w.sql.includes('UPDATE catalog_products'),
    );
    expect(update?.params).toEqual(['p1', 0]);
  });

  it('never goes below zero and counts a multi-unit line', async () => {
    const { svc, writes } = setup({
      lines: [{ ...line, quantity: 5 }],
      products: [{ ...part, quantity: 2 }],
    });
    await svc.applyOrder('o1');
    expect(
      writes.find((w) => w.sql.includes('UPDATE catalog_products'))?.params,
    ).toEqual(['p1', 0]);
  });

  it('takes a line off only once', async () => {
    const { svc, writes } = setup({
      lines: [line],
      products: [part],
      deducted: ['l1'],
    });
    expect(await svc.applyOrder('o1')).toBe(0);
    expect(writes.some((w) => w.sql.includes('UPDATE catalog_products'))).toBe(
      false,
    );
  });

  it.each([
    ['a part with warehouse stock', { ledger: true }],
    ['a unit a virtual store sold', { virtualSale: true }],
    [
      'a part a virtual store lists live in this store',
      { virtualListing: true },
    ],
    ['a SKU shared by two parts', { products: [part, { ...part, id: 'p2' }] }],
    ['an unknown SKU', { products: [] }],
  ])('leaves %s alone', async (_name, extra) => {
    const { svc, writes } = setup({
      lines: [line],
      products: [part],
      ...extra,
    });
    expect(await svc.applyOrder('o1')).toBe(0);
    expect(writes).toHaveLength(0);
  });

  it('ignores cancelled and refunded orders', async () => {
    for (const order of [
      { status: 'cancelled' },
      { channel_status: 'refunded' },
    ]) {
      const { svc, writes } = setup({ order, lines: [line], products: [part] });
      expect(await svc.applyOrder('o1')).toBe(0);
      expect(writes).toHaveLength(0);
    }
  });
});
