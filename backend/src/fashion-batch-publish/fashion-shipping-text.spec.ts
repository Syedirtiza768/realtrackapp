import {
  isPlaceholderDescription,
  isTemplateDescription,
  localizeShippingText,
  marketplaceCountry,
  placeLabel,
  shippingContextFrom,
  type ShippingTextContext,
} from './fashion-shipping-text.js';

// Lines as the artistic_USA MergeKart template rendered them before 2026-12-16.
const TEXAS = `
<!-- TITLE & SUBTITLE -->
<p class="t">Good Vibes Lifestyle T-Shirt – Size XL – Beige</p>
<p class="sub">Men &middot; Ships from Texas, USA &ndash; Washed &bull; Ironed &bull; Ready to wear</p>
<div class="ahp ahp0">
  <h3>Fast US shipping from Texas</h3>
  <p>All orders ship from our warehouse in Farmers Branch, Texas, USA.</p>
  <ul>
    <li>Orders are packed and handed to the carrier within 1 business day.</li>
    <li>Every order ships with tracking.</li>
    <li>No customs or import fees for US buyers.</li>
  </ul>
</div>
<div class="ahp ahp1">
  <h3>Easy returns</h3>
  <p>Returns are accepted within 30 days.</p>
</div>
<p>We hand-pick authentic brand fashion and ship it from our US warehouse. Every garment arrives</p>
<!-- POWERED BY MERGEKART FOOTER -->`;

// The same lines after the 2026-12-16 neutral template edit.
const NEUTRAL = `
<p class="sub">Men &middot; Ships with tracking &ndash; Washed</p>
<h3>Tracked shipping</h3>
<p>The item location, delivery time and shipping cost are shown in this listing&#39;s Shipping section.</p>
<li>The handling time is shown in this listing&#39;s Shipping section.</li>
<li>Import duties and taxes may apply to international shipments.</li>
<h3>Fuss-free returns</h3>
<p>Returns are accepted as shown in this listing&#39;s return policy.</p>
<p>We hand-pick quality fashion and ship it with tracking. Every garment arrives</p>`;

// PrimeWardrobe_New puts the subtitle dot inside a span.
const PW_SUB = `<span class="accent-dot">&middot;</span> Ships from Texas, USA
  <span class="accent-dot">&middot;</span> New with tags`;

// FashionStoryNewUpdated (note the word joiners eBay copy-paste left in).
const FS = `
<span><strong>Handling Time:</strong> 1 Business Day Dispatch</span>
<span><strong>Shipping:</strong> Free shipping across USA</span>
<p>⁠Ships from the USA with tracking.</p>
<p><strong>⁠No customs fees or import duties</strong> for US buyers.</p>`;

// Older (Dubai) Artistic Haul template.
const DUBAI_OLD =
  '<p><strong>Dispatch:</strong> Orders are dispatched from Dubai, UAE, within 1 business day after cleared payment.</p>';

const KARACHI: ShippingTextContext = {
  city: 'Karachi',
  country: 'PK',
  marketplaceCountry: 'US',
  handlingDays: 1,
  returnsAccepted: true,
  returnDays: 30,
};
const DUBAI: ShippingTextContext = {
  city: 'DUBAI',
  country: 'AE',
  marketplaceCountry: 'US',
  handlingDays: 2,
  returnsAccepted: true,
  returnDays: 30,
};
const DALLAS: ShippingTextContext = {
  city: 'Farmers Branch',
  stateOrProvince: 'TX',
  country: 'US',
  marketplaceCountry: 'US',
  handlingDays: 1,
  returnsAccepted: true,
  returnDays: 30,
};

describe('localizeShippingText', () => {
  it('rewrites the Texas template for a Karachi listing', () => {
    const r = localizeShippingText(TEXAS, KARACHI);
    expect(r.changed).toBe(true);
    expect(r.html).toContain('Men &middot; Ships from Karachi, Pakistan &ndash; Washed');
    expect(r.html).toContain('<h3>Tracked shipping from Karachi</h3>');
    expect(r.html).toContain('<p>This item ships from Karachi, Pakistan. Delivery time and shipping cost are shown in this listing&#39;s Shipping section.</p>');
    expect(r.html).toContain('<li>Orders are packed and handed to the carrier within 1 business day.</li>');
    expect(r.html).toContain('<li>Import duties and taxes may apply to international shipments.</li>');
    expect(r.html).toContain('<p>Returns are accepted within 30 days.</p>');
    expect(r.html).toContain('ship it from Karachi, Pakistan.');
    expect(r.html).not.toMatch(/Texas|Farmers Branch|US warehouse|No customs/);
    // Untouched parts stay byte-identical.
    expect(r.html).toContain('<li>Every order ships with tracking.</li>');
    expect(r.html).toContain('<!-- POWERED BY MERGEKART FOOTER -->');
  });

  it('is idempotent', () => {
    const once = localizeShippingText(TEXAS, KARACHI).html;
    const twice = localizeShippingText(once, KARACHI);
    expect(twice.changed).toBe(false);
    expect(twice.html).toBe(once);
  });

  it('fills the neutral template from the location and policies', () => {
    const r = localizeShippingText(NEUTRAL, DUBAI);
    expect(r.html).toContain('Ships from Dubai, UAE');
    expect(r.html).toContain('<h3>Tracked shipping from Dubai</h3>');
    expect(r.html).toContain('within 2 business days.');
    expect(r.html).toContain('<h3>Fuss-free 30-day returns</h3>');
    expect(r.html).toContain('ship it from Dubai, UAE.');
  });

  it('keeps the US-only promises for a US listing on eBay US', () => {
    const r = localizeShippingText(NEUTRAL, DALLAS);
    expect(r.html).toContain('Ships from Farmers Branch, Texas, USA');
    expect(r.html).toContain('<li>No customs or import fees for US buyers.</li>');
  });

  it('falls back to neutral text when the location is unknown', () => {
    const r = localizeShippingText(TEXAS, { marketplaceCountry: 'US' });
    expect(r.html).toContain('Men &middot; Ships with tracking &ndash;');
    expect(r.html).toContain('<h3>Tracked shipping</h3>');
    expect(r.html).toContain('The handling time is shown in this listing&#39;s Shipping section.');
    expect(r.html).toContain('<li>Import duties and taxes may apply to international shipments.</li>');
    expect(r.html).toContain("Returns are accepted as shown in this listing&#39;s return policy.");
    expect(r.html).not.toMatch(/Texas/);
  });

  it('says returns are not accepted when the policy says so', () => {
    const r = localizeShippingText(NEUTRAL, { ...KARACHI, returnsAccepted: false, returnDays: null });
    expect(localizeShippingText(NEUTRAL, { ...KARACHI, returnShippingPayer: 'SELLER' }).html).toContain(
      '<p>Returns are accepted within 30 days (free return shipping).</p>',
    );
    expect(r.html).toContain('Returns are not accepted for this item');
    expect(r.html).toContain('<h3>Fuss-free returns</h3>');
    // and back again once the policy changes
    expect(localizeShippingText(r.html, KARACHI).html).toContain('<p>Returns are accepted within 30 days.</p>');
  });

  it('handles the PrimeWardrobe span subtitle', () => {
    const r = localizeShippingText(PW_SUB, KARACHI);
    expect(r.html).toContain('&middot;</span> Ships from Karachi, Pakistan\n');
  });

  it('handles the FashionStory template', () => {
    const r = localizeShippingText(FS, { ...KARACHI, handlingDays: 3 });
    expect(r.html).toContain('<strong>Handling Time:</strong> 3 Business Days Dispatch');
    expect(r.html).toContain('<strong>Shipping:</strong> Tracked from Karachi, Pakistan');
    expect(r.html).toContain('<p>Ships from Karachi, Pakistan with tracking.</p>');
    expect(r.html).toContain('<p>Import duties and taxes may apply to international shipments.</p>');
    expect(r.html).not.toMatch(/USA|US buyers/);
  });

  it('rewrites the older Dubai dispatch line for another location', () => {
    const r = localizeShippingText(DUBAI_OLD, KARACHI);
    expect(r.html).toContain('Orders are dispatched from Karachi, Pakistan, within 1 business day after cleared payment.');
  });

  it('leaves descriptions without template lines alone', () => {
    const own = '<p>Pre-owned Victoria\'s Secret hoodie. Size S.</p>';
    expect(localizeShippingText(own, KARACHI)).toEqual({ html: own, changed: false, matched: [] });
  });
});

describe('helpers', () => {
  it('labels places', () => {
    expect(placeLabel(KARACHI)).toBe('Karachi, Pakistan');
    expect(placeLabel(DUBAI)).toBe('Dubai, UAE');
    expect(placeLabel(DALLAS)).toBe('Farmers Branch, Texas, USA');
    expect(placeLabel({ city: 'x' })).toBeNull();
  });

  it('maps marketplaces', () => {
    expect(marketplaceCountry('EBAY_US')).toBe('US');
    expect(marketplaceCountry('EBAY_GB')).toBe('GB');
    expect(marketplaceCountry('EBAY_XX')).toBeNull();
  });

  it('recognises MergeKart templates and catalogue placeholders', () => {
    expect(isTemplateDescription(TEXAS)).toBe(true);
    expect(isTemplateDescription('<p>Plain</p>')).toBe(false);
    expect(isTemplateDescription('<title>Fashion Story - Premium Collection</title>')).toBe(true);
    expect(isTemplateDescription('<h4>Shipping Details</h4><p>Ships with tracking.</p>')).toBe(true);
    expect(isPlaceholderDescription('Description for AVP-15392-XL', 'AVP-15392-XL')).toBe(true);
    expect(isPlaceholderDescription('<p>Description for AVP-1</p>', 'AVP-2')).toBe(false);
    expect(isPlaceholderDescription('', 'AVP-1')).toBe(true);
    expect(isPlaceholderDescription('A real description', 'AVP-1')).toBe(false);
    const disclaimer = 'Details not listed were not confirmed from the photos or seller notes and are omitted.';
    expect(isPlaceholderDescription(disclaimer, 'AVP-1')).toBe(true);
    expect(isPlaceholderDescription(`Primary color: Black White<br>${disclaimer}`, 'AVP-1')).toBe(true);
    expect(isPlaceholderDescription('Please review photos and item specifics carefully before purchase.', 'AVP-1')).toBe(true);
    expect(
      isPlaceholderDescription(`Item type: Sweater\nBrand: L.L.Bean\nDepartment: Men\nLabel size: XL\nPrimary color: Beige\n\n${disclaimer}`, 'AVP-1'),
    ).toBe(false);
  });
});

describe('shippingContextFrom', () => {
  it('reads eBay location and policy payloads', () => {
    expect(
      shippingContextFrom({
        address: { city: 'KARACHI', stateOrProvince: 'Sindh', country: 'PK' },
        fulfillmentPolicy: { handlingTime: { unit: 'DAY', value: 1 } },
        returnPolicy: { returnsAccepted: true, returnPeriod: { unit: 'DAY', value: 30 } },
        marketplaceId: 'EBAY_US',
      }),
    ).toEqual({
      city: 'KARACHI',
      stateOrProvince: 'Sindh',
      country: 'PK',
      marketplaceCountry: 'US',
      handlingDays: 1,
      returnsAccepted: true,
      returnDays: 30,
      returnShippingPayer: null,
    });
  });

  it('uses the international override for an item abroad (UAE stock on eBay US)', () => {
    const uae = {
      returnsAccepted: false,
      internationalOverride: { returnsAccepted: true, returnPeriod: { unit: 'DAY', value: 30 }, returnShippingCostPayer: 'BUYER' },
    };
    const abroad = shippingContextFrom({ address: { city: 'Dubai', country: 'AE' }, returnPolicy: uae, marketplaceId: 'EBAY_US' });
    expect(abroad).toMatchObject({ returnsAccepted: true, returnDays: 30, returnShippingPayer: 'BUYER' });
    expect(localizeShippingText('<p>Returns are accepted within 30 days.</p>', abroad).html).toBe(
      '<p>Returns are accepted within 30 days (buyer pays return shipping).</p>',
    );
    // A US item under the same policy is domestic: no returns.
    const home = shippingContextFrom({ address: { city: 'Dallas', country: 'US' }, returnPolicy: uae, marketplaceId: 'EBAY_US' });
    expect(home.returnsAccepted).toBe(false);
  });

  it('cleans city names that carry a region or country', () => {
    expect(placeLabel({ city: 'Dallas, Texas - United States', country: 'US' })).toBe('Dallas, Texas, USA');
    expect(placeLabel({ city: 'Dubai, AE', country: 'AE' })).toBe('Dubai, UAE');
  });

  it('copes with missing data', () => {
    expect(shippingContextFrom({ returnPolicy: { returnsAccepted: false } })).toMatchObject({
      country: null,
      handlingDays: null,
      returnsAccepted: false,
      returnDays: null,
    });
  });
});
