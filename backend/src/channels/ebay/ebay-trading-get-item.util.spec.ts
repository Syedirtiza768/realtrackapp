import {
  parseTradingGetItemResponse,
  parseTradingItemCompatibility,
  parseTradingItemSpecifics,
} from '../../channels/ebay/ebay-trading-get-item.util.js';

describe('ebay-trading-get-item.util', () => {
  const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
<GetItemResponse xmlns="urn:ebay:apis:eBLBaseComponents">
  <Item>
    <PictureDetails>
      <PictureURL>https://i.ebayimg.com/images/g/a1/s-l1600.jpg</PictureURL>
      <PictureURL>https://i.ebayimg.com/images/g/a2/s-l1600.jpg</PictureURL>
    </PictureDetails>
    <ItemSpecifics>
      <NameValueList><Name>Brand</Name><Value>Jeep</Value></NameValueList>
      <NameValueList>
        <Name>Manufacturer Part Number</Name>
        <Value>MPN-1</Value>
        <Value>MPN-2</Value>
      </NameValueList>
      <NameValueList><Name>OE/OEM Number</Name><Value>OEM-9</Value></NameValueList>
    </ItemSpecifics>
    <ItemCompatibilityList>
      <Compatibility>
        <NameValueList><Name>Year</Name><Value>2015</Value></NameValueList>
        <NameValueList><Name>Make</Name><Value>Jeep</Value></NameValueList>
        <NameValueList><Name>Model</Name><Value>Cherokee</Value></NameValueList>
        <CompatibilityNotes>AWD only</CompatibilityNotes>
      </Compatibility>
      <Compatibility>
        <NameValueList><Name>Year</Name><Value>2016</Value></NameValueList>
        <NameValueList><Name>Make</Name><Value>Jeep</Value></NameValueList>
        <NameValueList><Name>Model</Name><Value>Cherokee</Value></NameValueList>
      </Compatibility>
    </ItemCompatibilityList>
    <Description><![CDATA[<p>Test part</p>]]></Description>
  </Item>
</GetItemResponse>`;

  it('skips the BuyItNowPrice 0.0 eBay sends on fixed-price listings', () => {
    // As returned by GetItem for a live Motors listing, 2026-12-21.
    const xml = `<GetItemResponse><Item><ItemID>287511196311</ItemID>
      <ListingType>FixedPriceItem</ListingType>
      <BuyItNowPrice currencyID="USD">0.0</BuyItNowPrice>
      <SellingStatus>
        <ConvertedCurrentPrice currencyID="USD">93.99</ConvertedCurrentPrice>
        <CurrentPrice currencyID="USD">89.29</CurrentPrice>
      </SellingStatus>
      <StartPrice currencyID="USD">93.99</StartPrice>
    </Item></GetItemResponse>`;
    const d = parseTradingGetItemResponse(xml);
    expect(d.price).toBe(89.29);
    expect(d.startPrice).toBe(93.99);
    expect(d.currency).toBe('USD');
  });

  it('keeps an auction Buy It Now price', () => {
    const xml = `<GetItemResponse><Item><ItemID>1</ItemID>
      <BuyItNowPrice currencyID="USD">120.0</BuyItNowPrice>
      <SellingStatus><CurrentPrice currencyID="USD">50.0</CurrentPrice></SellingStatus>
      <StartPrice currencyID="USD">40.0</StartPrice>
    </Item></GetItemResponse>`;
    const d = parseTradingGetItemResponse(xml);
    expect(d.price).toBe(120);
    expect(d.startPrice).toBe(40);
  });

  it('parses all gallery image URLs', () => {
    const parsed = parseTradingGetItemResponse(sampleXml);
    expect(parsed.imageUrls).toEqual([
      'https://i.ebayimg.com/images/g/a1/s-l1600.jpg',
      'https://i.ebayimg.com/images/g/a2/s-l1600.jpg',
    ]);
  });

  it('falls back to GalleryURL when PictureURL is absent', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<GetItemResponse xmlns="urn:ebay:apis:eBLBaseComponents">
  <Item>
    <PictureDetails>
      <GalleryURL>https://i.ebayimg.com/images/g/thumb/s-l140.jpg</GalleryURL>
    </PictureDetails>
  </Item>
</GetItemResponse>`;
    const parsed = parseTradingGetItemResponse(xml);
    expect(parsed.imageUrls).toEqual([
      'https://i.ebayimg.com/images/g/thumb/s-l140.jpg',
    ]);
  });

  it('parses compatibility rows with notes', () => {
    const compat = parseTradingItemCompatibility(sampleXml);
    expect(compat?.compatibleProducts).toHaveLength(2);
    expect(compat?.compatibleProducts[0].compatibilityProperties).toEqual(
      expect.arrayContaining([
        { name: 'Year', value: '2015' },
        { name: 'Make', value: 'Jeep' },
        { name: 'Model', value: 'Cherokee' },
      ]),
    );
    expect(compat?.compatibleProducts[0].notes).toBe('AWD only');
  });

  it('returns empty compatibility when section is missing', () => {
    const compat = parseTradingItemCompatibility(
      '<Item><Title>x</Title></Item>',
    );
    expect(compat).toBeNull();
  });

  it('parses item specifics including multi-value names', () => {
    const specifics = parseTradingItemSpecifics(sampleXml);
    expect(specifics).toEqual({
      Brand: ['Jeep'],
      'Manufacturer Part Number': ['MPN-1', 'MPN-2'],
      'OE/OEM Number': ['OEM-9'],
    });
    const parsed = parseTradingGetItemResponse(sampleXml);
    expect(parsed.description).toBe('<p>Test part</p>');
    expect(parsed.itemSpecifics.Brand).toEqual(['Jeep']);
  });

  it('parses Seller Hub tracking and business policy fields for migration', () => {
    const parsed = parseTradingGetItemResponse(`<GetItemResponse>
      <Item>
        <InventoryTrackingMethod>ItemID</InventoryTrackingMethod>
        <ConditionDescription>Tested and working</ConditionDescription>
        <AutoPay>true</AutoPay>
        <SellerProfiles>
          <SellerPaymentProfile><PaymentProfileID>pay-1</PaymentProfileID></SellerPaymentProfile>
          <SellerShippingProfile><ShippingProfileID>ship-1</ShippingProfileID></SellerShippingProfile>
          <SellerReturnProfile><ReturnProfileID>return-1</ReturnProfileID></SellerReturnProfile>
        </SellerProfiles>
      </Item>
    </GetItemResponse>`);

    expect(parsed.inventoryTrackingMethod).toBe('ItemID');
    expect(parsed.conditionDescription).toBe('Tested and working');
    expect(parsed.listingDetails.immediatePayRequired).toBe(true);
    expect(parsed.paymentProfileId).toBe('pay-1');
    expect(parsed.shippingProfileId).toBe('ship-1');
    expect(parsed.returnProfileId).toBe('return-1');
  });
});
