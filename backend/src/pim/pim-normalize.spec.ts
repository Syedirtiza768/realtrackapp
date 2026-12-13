import {
  descriptionFlags,
  detectCondition,
  detectMake,
  detectPartType,
  detectPlacement,
  detectYears,
  extractPartNumbers,
  htmlToSegments,
  imageList,
  normalizePartNumber,
  normalizeProduct,
  normalizeSpecifics,
  parseExportLine,
  segmentKey,
} from './pim-normalize';

describe('pim-normalize', () => {
  describe('normalizeSpecifics', () => {
    it('reads the Name/Value/Source shape and keeps numbers as text', () => {
      const { specifics } = normalizeSpecifics([
        { Name: 'Brand', Value: 'BMW', Source: 'ItemSpecific' },
        {
          Name: 'Manufacturer Part Number',
          Value: 32106784716,
          Source: 'ItemSpecific',
        },
      ]);
      expect(specifics).toEqual({
        Brand: ['BMW'],
        'Manufacturer Part Number': ['32106784716'],
      });
    });

    it('reads the map shape and merges MPN into Manufacturer Part Number', () => {
      const { specifics } = normalizeSpecifics([
        {
          MPN: ['A2026260711'],
          Type: ['Carrier Plate'],
          Brand: ['Mercedes-Benz'],
        },
      ]);
      expect(specifics['Manufacturer Part Number']).toEqual(['A2026260711']);
      expect(specifics.Type).toEqual(['Carrier Plate']);
    });

    it('treats [] and [{}] as no specifics', () => {
      expect(normalizeSpecifics([]).specifics).toEqual({});
      expect(normalizeSpecifics([{}]).specifics).toEqual({});
    });

    it('maps German names to English, reports the locale and drops placeholders', () => {
      const { specifics, rawNames, locale } = normalizeSpecifics([
        { Name: 'Hersteller', Value: 'Audi' },
        { Name: 'Herstellernummer', Value: '8K0959802B' },
        { Name: 'UPC', Value: 'Does not apply' },
      ]);
      expect(specifics).toEqual({
        Brand: ['Audi'],
        'Manufacturer Part Number': ['8K0959802B'],
      });
      expect(rawNames.Brand).toBe('Hersteller');
      expect(locale).toBe('de');
    });

    it('collects repeated names into one list without duplicates', () => {
      const { specifics } = normalizeSpecifics([
        { name: 'Items Included', value: 'Bolt Kit' },
        { name: 'Items Included', value: 'Mount' },
        { name: 'Items Included', value: 'mount' },
      ]);
      expect(specifics['Items Included']).toEqual(['Bolt Kit', 'Mount']);
    });
  });

  describe('part numbers', () => {
    it('normalizes notation', () => {
      expect(normalizePartNumber('32-10-6-784-716')).toBe('32106784716');
      expect(normalizePartNumber('a 202 626 07 11')).toBe('A2026260711');
    });

    it('splits lists and drops the maker name in front of a number', () => {
      const numbers = extractPartNumbers(
        'TOYOTA 04465-02061, GENERAL MOTORS 95961360',
        {
          'Interchange Part Number': [
            'FEBI: 24368 , 103239',
            '1J0 407 181 , 357 407 182',
          ],
          'Manufacturer Part Number': ['0101-ZZE121F'],
        },
      );
      const byKind = (kind: string) =>
        numbers.filter((n) => n.kind === kind).map((n) => n.number);
      expect(byKind('mpn')).toEqual(['0446502061', '95961360']);
      expect(byKind('mpn_spec')).toEqual(['0101ZZE121F']);
      expect(byKind('interchange')).toEqual([
        '24368',
        '103239',
        '1J0407181',
        '357407182',
      ]);
    });

    it('ignores values that are not part numbers', () => {
      expect(extractPartNumbers('N/A, Genuine', {})).toEqual([]);
    });
  });

  describe('description', () => {
    const html = `<!DOCTYPE html><html><head><title>Store - X</title>
      <style>.a{color:red}</style></head><body>
      <div class="nav"><a href="#">Home</a><a href="#">About</a></div>
      <!-- note --><h1>2012 BMW 740Li Tie Rod</h1>
      <p>Left side, removed from a 62k&nbsp;mile car &amp; tested.</p>
      <script>alert(1)</script><p>Fast Shipping</p></body></html>`;

    it('returns visible text blocks only', () => {
      expect(htmlToSegments(html)).toEqual([
        'Home',
        'About',
        '2012 BMW 740Li Tie Rod',
        'Left side, removed from a 62k mile car & tested.',
        'Fast Shipping',
      ]);
    });

    it('keeps only text that is not template text or the title', () => {
      const product = normalizeProduct(
        {
          sku: 'S1',
          title: '2012 BMW 740Li Tie Rod',
          description: html,
          price: 10,
          quantity: 1,
        },
        {
          boilerplate: new Set(
            ['home', 'about', 'fast shipping'].map(segmentKey),
          ),
          partTypes: new Map(),
        },
      )!;
      expect(product.descriptionKind).toBe('html');
      expect(product.descriptionText).toBe(
        'Left side, removed from a 62k mile car & tested.',
      );
      expect(product.descriptionUniqueLen).toBe(product.descriptionText.length);
      expect(product.descriptionTemplate).toMatch(/^[0-9a-f]{8}$/);
      expect(product.descriptionFlags).toContain('script');
    });

    it('flags links that leave eBay, forms that submit and contact details', () => {
      expect(
        descriptionFlags('<a href="https://example.com/x">x</a>', 'x'),
      ).toContain('external_link');
      expect(
        descriptionFlags('<a href="https://www.ebay.com/str/x">x</a>', 'x'),
      ).toEqual([]);
      expect(
        descriptionFlags('<form action="/go"><input></form>', ''),
      ).toContain('form');
      expect(
        descriptionFlags(
          '<p>mail sales@example.com</p>',
          'mail sales@example.com',
        ),
      ).toContain('contact_info');
    });

    it('does not flag CSS-only radio galleries', () => {
      expect(
        descriptionFlags(
          '<input type="radio" name="image-selector" id="thumb-1" checked>',
          '',
        ),
      ).toEqual([]);
    });
  });

  describe('title', () => {
    it('reads year ranges but not digits inside part numbers', () => {
      expect(detectYears('2012 BMW 740Li Tie Rod 32106784716')).toEqual({
        from: 2012,
        to: 2012,
      });
      expect(detectYears('BMW 2006-2014 750Li Seat Motor')).toEqual({
        from: 2006,
        to: 2014,
      });
      expect(detectYears('2010–16 Kia Sportage Trim')).toEqual({
        from: 2010,
        to: 2016,
      });
      expect(detectYears('Mercedes C300 Sealing A0009821719')).toBeNull();
      expect(detectYears('Bracket 8K0-2010-B')).toBeNull();
    });

    it('finds the make that comes first and leaves ambiguous words alone', () => {
      expect(detectMake('2013 Volkswagen Tiguan Cover')).toBe('Volkswagen');
      expect(detectMake('VW Golf / Audi A3 Bushing')).toBe('Volkswagen');
      expect(detectMake('Range Rover Sport Bumper')).toBe('Land Rover');
      expect(detectMake('Seat Height Adjustment Motor')).toBeNull();
    });

    it('reads condition and placement', () => {
      expect(detectCondition('Carrier Plate A2026260711 OEM Used')).toBe(
        'used',
      );
      expect(detectCondition('Brand New Air Filter')).toBe('new');
      expect(detectCondition('Air Filter 7101539SX')).toBeNull();
      expect(detectPlacement('Front Left Interior Door Trim')).toBe(
        'Front, Left',
      );
      expect(detectPlacement('Left & Right Mirror Caps')).toBeNull();
    });

    it('takes the longest known part type of at least two words', () => {
      const types = new Map([
        ['control arm', 'Control Arm'],
        ['front lower control arm', 'Front Lower Control Arm'],
        ['liftgate', 'Liftgate'],
      ]);
      expect(
        detectPartType('MINI Cooper Front Lower Control Arm Wishbone', types),
      ).toBe('Front Lower Control Arm');
      expect(
        detectPartType('Cadillac Escalade Liftgate Window Strut', types),
      ).toBeNull();
    });
  });

  describe('normalizeProduct', () => {
    const ctx = {
      boilerplate: new Set<string>(),
      partTypes: new Map<string, string>(),
    };

    it('prefers the MPN item specific as the primary part number', () => {
      const product = normalizeProduct(
        {
          sku: '0101-ZZE121F',
          title: 'FEBEST Toyota Brake Pad Kit 0101-ZZE121F',
          mpn: 'TOYOTA 04465-02061',
          item_specifics: [
            { Name: 'Manufacturer Part Number', Value: '0101-ZZE121F' },
          ],
          source: 'vendor',
          category_name: 'eBay Motors:Parts & Accessories:Brakes:Brake Pads',
          images: [
            'https://i.ebayimg.com/a.jpg',
            'https://i.ebayimg.com/a.jpg',
          ],
          price: 38,
          quantity: 5,
        },
        ctx,
      )!;
      expect(product.primaryPartNumber).toBe('0101ZZE121F');
      expect(product.itemCondition).toBe('new');
      expect(product.conditionBasis).toBe('source');
      expect(product.categoryLeaf).toBe('Brake Pads');
      expect(product.categoryRoot).toBe('eBay Motors');
      expect(product.categoryDepth).toBe(4);
      expect(product.images).toHaveLength(1);
      expect(product.make).toBe('Toyota');
    });

    it('returns null without a SKU', () => {
      expect(normalizeProduct({ title: 'x' }, ctx)).toBeNull();
    });
  });

  describe('imageList', () => {
    it('splits two links glued together and drops repeats', () => {
      const { images, hosts, joined } = imageList([
        'https://a.example/1.jpghttps://b.example/2.jpg',
        'https://a.example/1.jpg',
      ]);
      expect(images).toEqual([
        'https://a.example/1.jpg',
        'https://b.example/2.jpg',
      ]);
      expect(hosts).toEqual(['a.example', 'b.example']);
      expect(joined).toBe(1);
    });
  });

  describe('parseExportLine', () => {
    it('handles the first, middle and last lines of the array', () => {
      expect(parseExportLine('[{"sku":"A"},')).toEqual({ sku: 'A' });
      expect(parseExportLine('{"sku":"B"},')).toEqual({ sku: 'B' });
      expect(parseExportLine('{"sku":"C"}')).toEqual({ sku: 'C' });
      expect(parseExportLine(']')).toBeNull();
      expect(parseExportLine('')).toBeNull();
    });
  });
});
