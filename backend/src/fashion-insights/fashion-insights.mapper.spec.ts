import {
  detectExportKind,
  mapExportListing,
  mapExportOrderLine,
  mapOmniOrderLine,
  mapTradingItem,
  mergeLiveListing,
  normalizeDepartment,
  parseDate,
  rowObject,
} from './fashion-insights.mapper';

describe('3Dsellers export mapping', () => {
  it('detects listings and orders files', () => {
    expect(
      detectExportKind(['item_id', 'title', 'sku', 'listing_status']),
    ).toBe('listings');
    expect(
      detectExportKind(['order_external_id', 'order_date', 'item_id']),
    ).toBe('orders');
    expect(detectExportKind(['foo'])).toBeNull();
  });

  it('maps a UK active listing with its specifics, photos and stock location', () => {
    const header = [
      'item_id',
      'title',
      'sku',
      'url',
      'start_time',
      'listing_status',
      'quantity',
      'quantity_sold',
      'price',
      'site_id',
      'seller_ebay_seller_id',
      'category_path',
      'country',
      'tags',
      'image_url 1',
      'image_url 2',
      'C:Brand',
      'C:Size',
      'C:Colour',
      'C:Department',
      'C:Type',
      'C:Condition',
    ];
    const row = [
      '123456789012',
      'Polo Ralph Lauren Jumper',
      'AV1-1',
      'https://ebay.co.uk/itm/1',
      '2026-08-04T07:24:41.000Z',
      'Active',
      '1',
      '0',
      '39.99',
      '3',
      'ArtisticHaulUSA',
      'Clothing:Men:Jumpers',
      'GB',
      'Low Views',
      'https://a',
      'https://b',
      'Polo Ralph Lauren',
      'L',
      'Navy',
      "Men's",
      'Jumper',
      'Pre-owned - Excellent',
    ];
    const l = mapExportListing(rowObject(header, row));
    expect(l).toMatchObject({
      itemId: '123456789012',
      sellerId: 'artistichaulusa',
      marketplace: 'UK',
      currency: 'GBP',
      status: 'active',
      price: 39.99,
      brand: 'Polo Ralph Lauren',
      color: 'Navy',
      department: 'Men',
      productType: 'Jumper',
      categoryLeaf: 'Jumpers',
      itemLocation: 'GB',
      imageCount: 2,
      specificsCount: 6,
    });
  });

  it('maps an order line without any buyer name or address', () => {
    const r = {
      order_external_id: '26-15396-22169',
      order_date: '2026-10-12 23:10:09',
      order_status: 'Completed',
      order_total: '28.42',
      order_profit: '23.21',
      order_refund_total: '0',
      order_currency: 'USD',
      order_paid_date: '2026-10-12 23:10:09',
      address_name: 'Jane Buyer',
      address_street1: '1 Main St',
      address_phone: '555',
      address_state: 'VA',
      address_country_code: 'US',
      buyer_username: 'jane123',
      item_id: '206615924485',
      item_title: 'Shirt',
      item_sku: 'FA10-1357',
      seller_ebay_seller_id: 'thefashionstory',
      seller_marketplace_name: 'US',
      transaction_price: '26.99',
      transaction_quantity: '1',
      transaction_final_value_fee: '4.6',
      transaction_shipping_status: 'ShippedWithTracking',
      transaction_shipping_date: '2026-10-14 18:38:00',
    };
    const line = mapExportOrderLine(r)!;
    expect(line).toMatchObject({
      lineId: '26-15396-22169:206615924485',
      status: 'shipped',
      lineTotal: 26.99,
      fee: 4.6,
      profit: 23.21,
      shipState: 'VA',
      shipCountry: 'US',
      marketplace: 'US',
    });
    expect(line.orderedAt.toISOString()).toBe('2026-10-12T23:10:09.000Z');
    expect(JSON.stringify(line)).not.toMatch(/Jane|Main St|jane123|555/);
    expect(line.buyerKey).toMatch(/^[0-9a-f]{16}$/);
  });

  it('marks cancelled and pending-shipment orders', () => {
    expect(
      mapExportOrderLine({
        order_external_id: '1',
        order_date: '2026-10-01 00:00:00',
        seller_ebay_seller_id: 's',
        order_status: 'Cancelled',
        item_id: '9',
      })!.status,
    ).toBe('cancelled');
    expect(
      mapExportOrderLine({
        order_external_id: '1',
        order_date: '2026-10-01 00:00:00',
        seller_ebay_seller_id: 's',
        order_status: 'Completed',
        order_paid_date: '2026-10-01 00:00:00',
        transaction_shipping_status: 'PendingShipment',
        item_id: '9',
      })!.status,
    ).toBe('awaiting_shipment');
  });

  it('normalises departments and dates', () => {
    expect(normalizeDepartment("Men's")).toBe('Men');
    expect(normalizeDepartment('Unisex Adult')).toBe('Unisex adults');
    expect(normalizeDepartment('Unisex Kids')).toBe('Kids');
    expect(parseDate('nonsense')).toBeNull();
  });
});

describe('eBay Trading item mapping (live sync)', () => {
  const detail = `<Item><ItemID>300000000001</ItemID><Site>UK</Site><SKU>AV9-1</SKU><Title>Nike Hoodie &amp; Co</Title>
    <Quantity>1</Quantity><Country>AE</Country><ConditionDisplayName>Pre-owned - Good</ConditionDisplayName>
    <ListingDetails><StartTime>2026-12-06T01:00:00.000Z</StartTime><ViewItemURL>https://www.ebay.co.uk/itm/300000000001</ViewItemURL></ListingDetails>
    <PrimaryCategory><CategoryID>155183</CategoryID><CategoryName>Clothing:Men:Hoodies</CategoryName></PrimaryCategory>
    <PictureDetails><PictureURL>a</PictureURL><PictureURL>b</PictureURL><PictureURL>c</PictureURL></PictureDetails>
    <ItemSpecifics><NameValueList><Name>Brand</Name><Value>Nike</Value></NameValueList><NameValueList><Name>Department</Name><Value>Men</Value></NameValueList><NameValueList><Name>Size</Name><Value>M</Value></NameValueList></ItemSpecifics>
    <SellingStatus><CurrentPrice currencyID="GBP">29.99</CurrentPrice><QuantitySold>0</QuantitySold><ListingStatus>Active</ListingStatus></SellingStatus></Item>`;

  it('maps a GetSellerList item with specifics and pictures', () => {
    const p = mapTradingItem(detail, 'artistichaulusa')!;
    expect(p).toMatchObject({
      itemId: '300000000001',
      marketplace: 'UK',
      currency: 'GBP',
      price: 29.99,
      status: 'active',
      title: 'Nike Hoodie & Co',
      imageCount: 3,
      siteKnown: true,
    });
    const merged = mergeLiveListing(undefined, p, new Date());
    expect(merged).toMatchObject({
      brand: 'Nike',
      department: 'Men',
      size: 'M',
      categoryLeaf: 'Hoodies',
      itemLocation: 'AE',
    });
  });

  it('applies a sale event without losing stored attributes', () => {
    const now = new Date('2026-12-06T10:00:00Z');
    const stored = {
      ...mergeLiveListing(
        undefined,
        mapTradingItem(detail, 'artistichaulusa')!,
        now,
      ),
      tags: 'Low Views',
    };
    const event = `<Item><ItemID>300000000001</ItemID><Quantity>1</Quantity><EndTime>2026-12-06T09:00:00.000Z</EndTime>
      <SellingStatus><CurrentPrice currencyID="GBP">29.99</CurrentPrice><QuantitySold>1</QuantitySold><ListingStatus>Completed</ListingStatus></SellingStatus></Item>`;
    const merged = mergeLiveListing(
      stored,
      mapTradingItem(event, 'artistichaulusa')!,
      now,
    );
    expect(merged).toMatchObject({
      status: 'ended',
      quantity: 0,
      quantitySold: 1,
      brand: 'Nike',
      marketplace: 'UK',
      tags: 'Low Views',
      imageCount: 3,
    });
    expect(merged.lastSaleAt?.toISOString()).toBe('2026-12-06T09:00:00.000Z');
  });
});

describe('Omni order mapping (live poll)', () => {
  it('uses the eBay channel status and treats a 0 fee as unknown', () => {
    const line = mapOmniOrderLine(
      {
        external_order_id: '07-15424-10674',
        channel_status: 'awaiting_shipment',
        status: 'pending',
        ordered_at: '2026-12-06T08:00:00Z',
        paid_at: null,
        shipped_at: null,
        currency: 'USD',
        total_amount: '45.00',
        marketplace_fee: '0',
        refund_amount: '0',
        shipping_country: 'US',
        shipping_state: 'TX',
        buyer_username: 'b',
        shipping_method: 'USPS',
        item_id: '206487182126',
        sku: 'AV2-1',
        title: 'Shirt',
        quantity: 1,
        total_price: '39.99',
      },
      'primewardrobeusa',
      'US',
    )!;
    expect(line).toMatchObject({
      lineId: '07-15424-10674:206487182126',
      status: 'awaiting_shipment',
      fee: null,
      lineTotal: 39.99,
      orderTotal: 45,
    });
  });
});

import { fillTrendGaps } from './fashion-insights.service';

describe('sales trend', () => {
  it('fills days without orders with zeros, from the period start to today', () => {
    const pts = fillTrendGaps(
      [
        {
          bucket: '2026-12-02T00:00:00.000Z',
          orders: 2,
          units: 2,
          salesUsd: 80,
          profitUsd: 50,
        },
      ],
      'day',
      new Date('2026-12-01T15:00:00Z'),
      new Date('2026-12-04T09:00:00Z'),
    );
    expect(pts.map((p) => [p.bucket.slice(0, 10), p.orders])).toEqual([
      ['2026-12-01', 0],
      ['2026-12-02', 2],
      ['2026-12-03', 0],
      ['2026-12-04', 0],
    ]);
  });
  it('starts weeks on Monday, matching Postgres date_trunc', () => {
    const pts = fillTrendGaps(
      [],
      'week',
      new Date('2026-11-25T00:00:00Z'),
      new Date('2026-12-06T00:00:00Z'),
    );
    expect(pts.map((p) => p.bucket.slice(0, 10))).toEqual([
      '2026-11-23',
      '2026-11-30',
    ]);
  });
});
