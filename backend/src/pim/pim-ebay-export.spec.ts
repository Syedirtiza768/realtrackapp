import {
  actionHeader,
  chooseSpecificColumns,
  compatibilityRows,
  conditionId,
  descriptionHtml,
  EBAY_MAX_COMPATIBILITY,
  FIELD_SPECIFICS,
  headerColumns,
  hubCell,
  listingBlock,
  photoUrls,
  SELLER_HUB_MAX_LINES,
  SellerHubFileSplitter,
  specificValue,
  type PimExportProduct,
  type SellerHubOptions,
} from './pim-ebay-export.js';

const opts: SellerHubOptions = {
  country: 'AE',
  location: 'Dubai',
  skipProblems: true,
  fitment: true,
  zeroQtyAsOne: false,
};

const product = (over: Partial<PimExportProduct> = {}): PimExportProduct => ({
  sku: 'BLA-1',
  title: 'Front Brake Caliper Toyota Corolla 2014-2019',
  brand: 'Toyota',
  mpn: '47730-02420',
  category_id: '33564',
  category_name: 'Brake Calipers',
  price: '89.5',
  currency: 'USD',
  quantity: 2,
  images: ['https://i.ebayimg.com/00/s/MTUw/z/abc/$_1.JPG?set_id=8800005007'],
  specifics: { Brand: ['Toyota'], 'Placement on Vehicle': ['Front', 'Left'] },
  description_text: 'Good used caliper.',
  part_type: 'Brake Caliper',
  placement: null,
  country_of_origin: null,
  item_condition: 'used',
  primary_part_number: '4773002420',
  locale: 'en',
  ...over,
});

/** Splits one CSV line into cells (handles quoted cells). */
function cells(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out;
}

describe('PIM → eBay Seller Hub export', () => {
  it('uses the eBay Motors Action header with the location country', () => {
    expect(actionHeader('AE')).toBe('*Action(SiteID=eBayMotors|Country=AE|Currency=USD|Version=1193)');
    expect(actionHeader('x')).toContain('Country=US');
  });

  it('maps conditions to eBay ids', () => {
    expect([conditionId('new'), conditionId('used'), conditionId('remanufactured'), conditionId(null)]).toEqual([
      '1000',
      '3000',
      '2500',
      '',
    ]);
  });

  it('links eBay photos at full size, drops duplicates and non-URLs, keeps 24', () => {
    expect(
      photoUrls([
        'https://i.ebayimg.com/00/s/A/z/x/$_1.JPG?set_id=2',
        'https://i.ebayimg.com/00/s/A/z/x/$_1.JPG?set_id=8',
        'https://i.ebayimg.com/images/g/y/s-l400.jpg',
        'https://app.omnicoreholding.com/api/storage/serve/a.jpg',
        'not a url',
        42,
      ]),
    ).toEqual([
      'https://i.ebayimg.com/00/s/A/z/x/$_57.JPG',
      'https://i.ebayimg.com/images/g/y/s-l1600.jpg',
      'https://app.omnicoreholding.com/api/storage/serve/a.jpg',
    ]);
    expect(photoUrls(Array.from({ length: 30 }, (_, i) => `https://x.test/${i}.jpg`))).toHaveLength(24);
  });

  it('expands year ranges into one compatibility row per year, deduplicated and capped', () => {
    const out = compatibilityRows([
      { year_from: 2016, year_to: 2017, make: 'Fiat', model: '500X', trim: 'Lounge', engine: '2.4L' },
      { year_from: 2016, year_to: 2016, make: 'Fiat', model: '500X', trim: 'Lounge', engine: '2.4L' },
      { year_from: 2015, year_to: 2015, make: 'Audi', model: 'A4|B9', trim: '', engine: null },
    ]);
    expect(out).toEqual({
      rows: [
        'Year=2015|Make=Audi|Model=A4 B9',
        'Year=2016|Make=Fiat|Model=500X|Trim=Lounge|Engine=2.4L',
        'Year=2017|Make=Fiat|Model=500X|Trim=Lounge|Engine=2.4L',
      ],
      total: 3,
      truncated: false,
    });
    const many = compatibilityRows(
      Array.from({ length: 200 }, (_, i) => ({ year_from: 1990, year_to: 2010, make: 'Ford', model: `M${i}` })),
    );
    expect(many.rows).toHaveLength(EBAY_MAX_COMPATIBILITY);
    expect(many).toMatchObject({ total: 4200, truncated: true });
    // Seller Hub counts the listing row with its compatibility rows: 3,000 fails (BAF.Error.3).
    expect(EBAY_MAX_COMPATIBILITY + 1).toBeLessThanOrEqual(3000);
    expect(EBAY_MAX_COMPATIBILITY).toBe(2999);
  });

  it('joins several specific values with | and cuts long ones', () => {
    expect(specificValue(['Front', 'Left'])).toEqual({ text: 'Front|Left', cut: false });
    expect(specificValue('x'.repeat(70)).cut).toBe(true);
  });

  it('picks field specifics first, then the most common names', () => {
    const { columns, dropped } = chooseSpecificColumns([
      { name: 'Material', count: 5 },
      { name: 'Brand', count: 9 },
      { name: 'Bad|Name', count: 99 },
    ]);
    expect(columns.slice(0, 7)).toEqual([
      'Brand',
      'Manufacturer Part Number',
      'OE/OEM Part Number',
      'Type',
      'Placement on Vehicle',
      'Country of Origin',
      'Material',
    ]);
    expect(dropped).toBe(0);
  });

  it('writes the product row and its compatibility rows', () => {
    const spec = ['Brand', 'Manufacturer Part Number', 'OE/OEM Part Number', 'Type', 'Placement on Vehicle'];
    const cols = headerColumns(spec);
    const block = listingBlock(
      product(),
      [{ year_from: 2014, year_to: 2015, make: 'Toyota', model: 'Corolla' }],
      spec,
      { ...opts, shippingProfile: 'Ship 0.1-2KG' },
    );
    expect(block.problems).toEqual([]);
    expect(block.lines).toHaveLength(3);
    const row = cells(block.lines[0]);
    const get = (c: string) => row[cols.indexOf(c)];
    expect(get('ACTION')).toBe('Add');
    expect(get('Custom label (SKU)')).toBe('BLA-1');
    expect(get('Start price')).toBe('89.50');
    expect(get('Condition ID')).toBe('3000');
    expect(get('Item photo URL')).toBe('https://i.ebayimg.com/00/s/MTUw/z/abc/$_57.JPG');
    expect(get('Format')).toBe('FixedPrice');
    expect(get('Duration')).toBe('GTC');
    expect(get('Location')).toBe('Dubai');
    expect(get('Shipping profile name')).toBe('Ship 0.1-2KG');
    expect(get('Description')).toBe('<p>Good used caliper.</p>');
    expect(get('C:Brand')).toBe('Toyota');
    expect(get('C:Manufacturer Part Number')).toBe('47730-02420');
    expect(get('C:OE/OEM Part Number')).toBe('4773002420');
    expect(get('C:Type')).toBe('Brake Caliper');
    expect(get('C:Placement on Vehicle')).toBe('Front|Left');
    const child = cells(block.lines[1]);
    expect(child).toHaveLength(cols.length);
    expect(child[cols.indexOf('Relationship')]).toBe('Compatibility');
    expect(child[cols.indexOf('Relationship details')]).toBe('Year=2014|Make=Toyota|Model=Corolla');
    expect(child[cols.indexOf('Custom label (SKU)')]).toBe('');
  });

  it('reports what Seller Hub would reject', () => {
    const block = listingBlock(
      product({ category_id: null, price: null, quantity: 0, images: [], item_condition: null, brand: null, specifics: {} }),
      [],
      ['Brand'],
      opts,
    );
    expect(block.problems).toEqual([
      'no eBay category',
      'no price',
      'no stock (quantity 0)',
      'no condition',
      'no usable photo URL',
      'no Brand',
    ]);
    expect(block.warnings).toContain('no vehicle compatibility');
    const one = listingBlock(product({ quantity: 0 }), [], ['Brand'], { ...opts, zeroQtyAsOne: true });
    expect(one.problems).toEqual([]);
    expect(one.warnings).toContain('no stock; listed with quantity 1');
  });

  it('keeps every CSV row on one line', () => {
    expect(descriptionHtml('<div>\r\n  <b>OEM</b>\n</div>', 't')).toBe('<div> <b>OEM</b> </div>');
    expect(descriptionHtml('Line one\r\nline two\n\nNext & last', 't')).toBe('<p>Line one<br>line two</p><p>Next &amp; last</p>');
    const block = listingBlock(product({ description_text: '<p>a</p>\n<p>b</p>' }), [], ['Brand'], opts);
    expect(block.lines.every((l) => !/[\r\n]/.test(l))).toBe(true);
  });

  it('keeps SKUs and titles unchanged (no spreadsheet formula guard)', () => {
    expect(hubCell('-12345')).toBe('-12345');
    expect(hubCell('a,b')).toBe('"a,b"');
    expect(hubCell('say "hi"')).toBe('"say ""hi"""');
  });

  it('splits files under the line limit without splitting a listing', () => {
    const split = new SellerHubFileSplitter(['h1', 'h2']);
    const block = Array.from({ length: 50_000 }, (_, i) => `row${i}`);
    expect(split.add(block)).toBeNull();
    expect(split.add(block)).toBeNull();
    const done = split.add(block);
    expect(done).not.toBeNull();
    expect(done!.split('\r\n').filter(Boolean).length).toBe(100_002);
    expect(100_002).toBeLessThan(SELLER_HUB_MAX_LINES);
    const last = split.flush()!;
    expect(last.startsWith('﻿h1\r\nh2\r\nrow0')).toBe(true);
    expect(split.flush()).toBeNull();
  });
});

describe('selling price and supplier details', () => {
  const start = (over: Partial<PimExportProduct>) => {
    const block = listingBlock(product(over), [], [], opts);
    const at = headerColumns([]).indexOf('Start price');
    return { problems: block.problems, price: cells(block.lines[0])[at] };
  };

  it('sells at the selling price, whatever the supplier currency', () => {
    expect(
      start({ price: '100', currency: 'AED', selling_price: '40.00', selling_currency: 'USD' }),
    ).toEqual({ problems: [], price: '40.00' });
  });

  it('still refuses a supplier price in another currency without a selling price', () => {
    expect(
      start({ price: '100', currency: 'AED', selling_price: null, selling_currency: null }).problems,
    ).toContain('price is in AED, the file is USD');
  });

  it('refuses a selling price that is not in USD', () => {
    expect(
      start({ price: '100', currency: 'USD', selling_price: '40', selling_currency: 'AED' }).problems,
    ).toContain('price is in AED, the file is USD');
  });

  it('never offers supplier details as columns', () => {
    const names = ['Supplier Price', 'Supplier Stock Sharjah', 'Description (supplier)', 'Material'];
    const { columns, dropped } = chooseSpecificColumns(names.map((name) => ({ name, count: 9 })));
    expect(columns).toEqual([...FIELD_SPECIFICS, 'Material']);
    expect(dropped).toBe(0);
  });

  it('never writes supplier details, even when a column asks for them', () => {
    const block = listingBlock(
      product({ specifics: { Brand: ['FEBEST'], 'Supplier Price': ['13.26'] } }),
      [],
      [...FIELD_SPECIFICS, 'Supplier Price'],
      opts,
    );
    expect(block.lines.join('\n')).not.toContain('13.26');
  });
});
