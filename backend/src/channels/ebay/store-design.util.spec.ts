import {
  cleanHtml,
  designWords,
  ownHtmlProblem,
  productText,
  renderDesign,
  returnsText,
  starterDesigns,
  type DesignData,
  type StoreDesign,
} from './store-design.util.js';

const text = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

// The four layouts that wrap most of the catalogue's descriptions, shortened.
const BOXED =
  '<div style="font-family:Arial,sans-serif;max-width:800px;margin:auto"><h2 style="background:#222">Product Information</h2><div style="padding:10px"><p>Used OEM CV axle 97033202403.</p></div><div style="margin-top:10px"><b>Payment:</b> Online payment via eBay checkout.<br><b>Returns:</b> 14-day returns accepted. Buyer pays return shipping.</div></div>';
const BANNER =
  '<style>.a{color:red}</style><div class="wrapper"><div class="container"><img src="https://gridximges.example/BLK_Banner.jpeg"><h1 class="title">Mercedes Air Duct</h1><div class="main-content"><div class="product-details"><h3>Product Description</h3><p>Genuine air duct A2218300023.</p><ul style="list-style:none;padding-left:0;"><li>✅ 100% tested By Blackline Auto\'s Quality Team</li></ul><div class="seller-info"><h3>Payment, Shipping & Returns</h3><ul><li>Return Policy: We accept 14 days returns.</li></ul></div></div></div><div class="disclaimer"><p>Notice</p></div></div></div>';
const TABS =
  '<style>.tab{}</style><div class="tab-wrap"><div class="tab-title">Product Information</div><div class="product-description"><div><p>Battery clamp D2BZ10718A.</p></div><p>Compatibility: Fits 2016 Ford Fiesta.</p></div><div class="fitment-section"><h3>Vehicle Compatibility</h3><table><tr><td>2016</td></tr></table></div><input type="radio"><div class="tab-content">- We accept 14-day returns.</div></div>';
const SECTIONS =
  '<div style="max-width:800px"><h2>FEBI 39017 – Engine Mounting</h2><h3>Product Overview</h3><p>Engine mounting for Audi Q5.</p><h3>Vehicle Compatibility</h3><ul><li>Audi Q5</li></ul><h3>Specifications</h3><table><tr><td>OE</td><td>22 11 6 855 456</td></tr></table></div>';

describe('product text of a stored description', () => {
  it.each([
    [BOXED, 'Used OEM CV axle 97033202403.'],
    [BANNER, 'Genuine air duct A2218300023.'],
    [TABS, 'Battery clamp D2BZ10718A. Compatibility: Fits 2016 Ford Fiesta.'],
  ])('takes the text out of an older layout', (stored, expected) => {
    expect(text(productText(stored))).toBe(expected);
  });

  it('leaves out vehicles when the design shows them itself', () => {
    expect(text(productText(TABS, { withoutVehicles: true }))).toBe(
      'Battery clamp D2BZ10718A.',
    );
    const sections = text(productText(SECTIONS, { withoutVehicles: true }));
    expect(sections).toBe(
      'Product Overview Engine mounting for Audi Q5. Specifications OE 22 11 6 855 456',
    );
    expect(text(productText(SECTIONS))).toContain('Vehicle Compatibility');
  });

  it('copes with a layout cut off in the middle', () => {
    const cut = productText(TABS.slice(0, 180));
    expect(cut).toContain('Battery clamp D2BZ10718A.</p></div>');
    expect(cut).toMatch(/Compatibil<\/p>$/);
    expect(text(productText(BANNER.slice(0, 330)))).toContain('Genuine air');
  });

  it('keeps plain text and drops separate policy lines', () => {
    expect(productText('Line one\nLine two\n\nNext <part> & more')).toBe(
      '<p style="margin:0 0 10px">Line one<br>Line two</p><p style="margin:0 0 10px">Next &lt;part&gt; &amp; more</p>',
    );
    expect(
      text(
        productText(
          '<p>Good pump.</p><p><b>Returns:</b> 14 days.</p><ul><li>Shipping Policy: DHL</li><li>Tested</li></ul>',
        ),
      ),
    ).toBe('Good pump. Tested');
    expect(text(productText('<p>Shipping bracket, left.</p>'))).toBe(
      'Shipping bracket, left.',
    );
    expect(productText('')).toBe('');
  });

  it('never loses everything', () => {
    expect(text(productText('<p>Returns: 14 days</p>'))).toBe(
      'Returns: 14 days',
    );
  });
});

describe('cleanHtml', () => {
  it('removes attributes, scripts, links and pictures, and closes tags', () => {
    expect(
      cleanHtml(
        '<p onclick="x()">A <a href="https://evil.example">link</a><img src=x><script>bad()</script></p><b>open',
      ),
    ).toBe('<p style="margin:0 0 10px">A link </p><b>open</b>');
    expect(cleanHtml('2 < 3 and <b title="a>b">bold</b> &amp; &nbsp;')).toBe(
      '2 &lt; 3 and <b>bold</b> &amp; &nbsp;',
    );
    expect(cleanHtml('</div></p>text<p></p>')).toBe('text');
  });
});

describe("a store's own HTML", () => {
  it.each([
    ['<script>x</script>', /script/],
    ['<IFRAME src="https://a.example">', /iframe/],
    ['<form>', /form/],
    ['<p onmouseover="x">', /onclick/],
    ['<img src="http://a.example/x.png">', /https/],
    ['<img src=//a.example/x.png>', /https/],
    ['<a href="https://shop.example">x</a>', /eBay pages only/],
    ['<a href="https://ebay.com.evil.example">x</a>', /eBay pages only/],
    ['<a href="javascript:alert(1)">x</a>', /javascript/],
    ['<p style="background:url(http://a.example)">', /Background/],
  ])('refuses %s', (html, reason) => {
    expect(ownHtmlProblem(html)).toMatch(reason);
  });

  it('accepts pictures over https and links to eBay', () => {
    expect(
      ownHtmlProblem(
        '<table><tr><td><img src="https://a.example/x.png"><a href="https://www.ebay.com.au/str/shop">Shop</a></td></tr></table>',
      ),
    ).toBeNull();
  });
});

describe('renderDesign', () => {
  const data: DesignData = {
    storeName: 'Demo & Sons',
    marketplaceId: 'EBAY_MOTORS_US',
    title: 'Audi A4 <B8> Bumper',
    sku: 'S1',
    description: BOXED,
    condition: 'Light scratches',
    specifics: {
      Brand: ['Audi'],
      MPN: ['8K0807105'],
      UPC: ['Does not apply'],
      'Placement on Vehicle': ['Front', 'Left'],
    },
    vehicles: [{ year: '2009-2012', make: 'Audi', model: 'A4' }],
    photos: ['https://i.ebayimg.com/1.jpg', 'https://i.ebayimg.com/2.jpg'],
    returns: { accepted: true, days: 30, buyerPays: true },
    handlingDays: 3,
  };
  const design = (blocks: StoreDesign['blocks']): StoreDesign => ({
    look: { accent: '#ffcc00', font: 'Arial' },
    blocks,
  });

  it('fills the blocks from the part, escaped', () => {
    const html = renderDesign(
      design([
        { type: 'header' },
        { type: 'title' },
        { type: 'photos', count: 1 },
        { type: 'description' },
        { type: 'specifics' },
        { type: 'vehicles' },
        { type: 'shipping', text: 'By DHL.\n\n- Tracked\n- Insured' },
        { type: 'returns' },
        { type: 'text', heading: 'Ask {store}', text: 'SKU {sku}, {mpn}, {x}' },
      ]),
      data,
    );
    expect(html).toContain('Demo &amp; Sons');
    expect(html).toContain('Audi A4 &lt;B8&gt; Bumper');
    expect(html).toContain('https://i.ebayimg.com/1.jpg');
    expect(html).not.toContain('https://i.ebayimg.com/2.jpg');
    const words = text(html);
    expect(words).toContain('Description Used OEM CV axle 97033202403.');
    expect(words).toContain('Placement on Vehicle Front, Left');
    expect(words).not.toContain('Does not apply');
    expect(words).toContain(
      'Fits these vehicles Year Make Model 2009-2012 Audi A4',
    );
    expect(words).toContain(
      'Sent within 3 business days. By DHL. Tracked Insured',
    );
    expect(words).toContain(
      'Returns accepted within 30 days. Buyer pays return shipping.',
    );
    expect(words).not.toContain('14-day');
    expect(words).toContain('Ask Demo &amp; Sons SKU S1, 8K0807105, {x}');
    // Dark letters on a light store colour.
    expect(html).toContain('background:#ffcc00;color:#111111');
    expect(ownHtmlProblem(html)).toBeNull();
  });

  it('hides blocks that have nothing to show', () => {
    const html = renderDesign(
      design([
        { type: 'vehicles' },
        { type: 'photos' },
        { type: 'text', text: ' ' },
        { type: 'description' },
      ]),
      { ...data, vehicles: [], photos: [], description: 'Lamp' },
    );
    expect(text(html)).toBe('Description Lamp');
  });

  it('keeps a long vehicle list short and points to the listing', () => {
    const vehicles = Array.from({ length: 90 }, (_, i) => ({
      year: '2010',
      make: 'Audi',
      model: `M${i}`,
    }));
    const html = renderDesign(design([{ type: 'vehicles' }]), {
      ...data,
      vehicles,
    });
    expect(html.match(/<tr>/g)).toHaveLength(61);
    expect(html).toContain('compatibility list');
  });

  it('speaks German on eBay Germany', () => {
    const [first] = starterDesigns('EBAY_DE');
    const words = text(
      renderDesign(first, { ...data, marketplaceId: 'EBAY_DE' }),
    );
    expect(words).toContain('Beschreibung');
    expect(words).toContain('Rücknahme innerhalb von 30 Tagen.');
    expect(words).not.toMatch(/Returns|Shipping|Item specifics/);
  });

  it('never promises terms it does not know', () => {
    const en = designWords('EBAY_US');
    expect(returnsText(null, en)).toBe(
      'See the return policy of this listing.',
    );
    expect(
      returnsText({ accepted: false, days: null, buyerPays: null }, en),
    ).toBe('Returns are not accepted.');
    expect(
      text(
        renderDesign(design([{ type: 'shipping' }]), {
          ...data,
          handlingDays: null,
        }),
      ),
    ).toBe('');
  });
});
