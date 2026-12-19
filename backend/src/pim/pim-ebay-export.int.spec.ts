import { DataSource } from 'typeorm';
import type { PimEbayExportDto } from './pim.dto.js';
import { PimService } from './pim.service.js';

// Disposable PostgreSQL with the repository's migrations applied (docs/operations/TESTING.md).
const url = process.env.PIM_IT_DATABASE_URL;
const suite = url ? describe : describe.skip;

/** Minimal CSV parser for the checks (quoted cells, CRLF lines). */
function parse(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let quoted = false;
  const body = text.replace(/^﻿/, '');
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quoted) {
      if (c === '"' && body[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(cur);
      cur = '';
    } else if (c === '\r' && body[i + 1] === '\n') {
      row.push(cur);
      rows.push(row);
      row = [];
      cur = '';
      i++;
    } else cur += c;
  }
  if (cur || row.length) rows.push([...row, cur]);
  return rows;
}

suite('PIM → Seller Hub export with PostgreSQL', () => {
  let db: DataSource;
  let pim: PimService;
  const tag = `SHX${Date.now()}`;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    db = new DataSource({ type: 'postgres', url });
    await db.initialize();
    pim = new PimService(db, {} as never);
    const insert = async (key: string, cols: Record<string, unknown>) => {
      const names = Object.keys(cols);
      const [row] = await db.query<Array<{ id: string }>>(
        `INSERT INTO pim_products (${names.map((n) => `"${n}"`).join(', ')})
         VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
        names.map((n) => cols[n]),
      );
      ids[key] = String(row.id);
    };
    await insert('ready', {
      sku: `${tag}-1`,
      title: `${tag} Front Brake Caliper Toyota Corolla`,
      brand: 'Toyota',
      mpn: '47730-02420',
      category_id: '33564',
      category_leaf: 'Brake Calipers',
      price: 89.5,
      currency: 'USD',
      quantity: 2,
      images: JSON.stringify(['https://i.ebayimg.com/00/s/A/z/x/$_1.JPG?set_id=8']),
      image_count: 1,
      specifics: JSON.stringify({ Brand: ['Toyota'], Material: ['Cast Iron'], 'Placement on Vehicle': ['Front', 'Left'] }),
      description_text: '<p>Caliper, tested.</p>',
      item_condition: 'used',
      ebay_status: 'ready',
    });
    await insert('nocat', {
      sku: `${tag}-2`,
      title: `${tag} Headlight without category`,
      brand: 'Honda',
      price: 50,
      currency: 'USD',
      quantity: 1,
      images: JSON.stringify(['https://example.test/a.jpg']),
      item_condition: 'new',
      ebay_status: 'blocked',
    });
    await db.query(
      `INSERT INTO pim_product_fitments (product_id, year_from, year_to, make, model, trim, engine, source)
       VALUES ($1, 2014, 2016, 'Toyota', 'Corolla', '', '', 'catalog'),
              ($1, 2015, 2015, 'Toyota', 'Corolla', '', '', 'mvl')`,
      [ids.ready],
    );
  }, 30_000);

  afterAll(async () => {
    if (!db?.isInitialized) return;
    await db.query(`DELETE FROM pim_products WHERE sku LIKE $1`, [`${tag}-%`]);
    await db.destroy();
  });

  async function files(dto: Partial<PimEbayExportDto>) {
    const out: Record<string, string> = {};
    for await (const f of pim.sellerHubFiles(dto as PimEbayExportDto, '2026-12-15'))
      out[f.name] = f.content;
    return out;
  }

  it('writes an upload file with specifics, photos and one compatibility row per year', async () => {
    const out = await files({ q: tag });
    expect(Object.keys(out).sort()).toEqual([
      'README.txt',
      'pim-ebay-seller-hub-2026-12-15-part01.csv',
      'pim-ebay-seller-hub-2026-12-15-report.csv',
    ]);
    const rows = parse(out['pim-ebay-seller-hub-2026-12-15-part01.csv']);
    expect(rows[0][0]).toBe('#INFO');
    const header = rows[3];
    expect(header[0]).toBe('*Action(SiteID=eBayMotors|Country=AE|Currency=USD|Version=1193)');
    expect(header).toEqual(expect.arrayContaining(['C:Brand', 'C:Material', 'C:Placement on Vehicle']));
    const col = (name: string) => header.indexOf(name);
    const data = rows.slice(4);
    expect(data).toHaveLength(4); // the product + 2014, 2015, 2016 (2015 deduplicated)
    expect(data[0][col('Custom label (SKU)')]).toBe(`${tag}-1`);
    expect(data[0][col('Category ID')]).toBe('33564');
    expect(data[0][col('Item photo URL')]).toBe('https://i.ebayimg.com/00/s/A/z/x/$_57.JPG');
    expect(data[0][col('C:Material')]).toBe('Cast Iron');
    expect(data[0][col('C:Placement on Vehicle')]).toBe('Front|Left');
    expect(data[0][col('Location')]).toBe('Dubai');
    expect(data.slice(1).map((r) => r[col('Relationship details')])).toEqual([
      'Year=2014|Make=Toyota|Model=Corolla',
      'Year=2015|Make=Toyota|Model=Corolla',
      'Year=2016|Make=Toyota|Model=Corolla',
    ]);
    const report = parse(out['pim-ebay-seller-hub-2026-12-15-report.csv']);
    expect(report.slice(1).map((r) => [r[0], r[1], r[2], r[3]])).toEqual([
      [`${tag}-1`, 'pim-ebay-seller-hub-2026-12-15-part01.csv', 'exported', ''],
      [`${tag}-2`, '', 'left out', 'no eBay category'],
    ]);
    expect(out['README.txt']).toContain('Listings in the files: 1 (3 vehicle compatibility rows), in 1 file(s).');
  });

  it('exports chosen ids only, with policies, and can include rejected rows', async () => {
    const out = await files({
      ids: `${ids.nocat}`,
      skipProblems: false,
      country: 'US',
      location: 'Dallas',
      shippingProfile: 'Ship 0.1-2KG',
    });
    const rows = parse(out['pim-ebay-seller-hub-2026-12-15-part01.csv']);
    const header = rows[3];
    expect(header[0]).toContain('Country=US');
    const data = rows.slice(4);
    expect(data).toHaveLength(1);
    expect(data[0][header.indexOf('Custom label (SKU)')]).toBe(`${tag}-2`);
    expect(data[0][header.indexOf('Shipping profile name')]).toBe('Ship 0.1-2KG');
    expect(data[0][header.indexOf('Location')]).toBe('Dallas');
    const report = parse(out['pim-ebay-seller-hub-2026-12-15-report.csv']);
    expect(report[1][2]).toBe('exported with problems');
  });

  it('uses the same filters as the product list', async () => {
    const out = await files({ q: tag, ebayStatus: 'ready', fitment: false });
    const data = parse(out['pim-ebay-seller-hub-2026-12-15-part01.csv']).slice(4);
    expect(data).toHaveLength(1);
  });
});
