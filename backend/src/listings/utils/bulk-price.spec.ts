import { adjustedPrice, currentPrice, priceColumns } from './bulk-price';

describe('bulk price maths', () => {
  it('prefers the numeric column and falls back to the text price', () => {
    expect(currentPrice({ startPriceNum: 40, startPrice: '39.99' })).toBe(40);
    expect(currentPrice({ startPriceNum: null, startPrice: '19,50' })).toBe(19.5);
    expect(currentPrice({ startPriceNum: '12.5' as unknown as number })).toBe(12.5);
    expect(currentPrice({ startPriceNum: null, startPrice: null })).toBeNaN();
  });

  it('marks up and down, rounded to cents', () => {
    expect(adjustedPrice(100, 'markup', 10)).toBe(110);
    expect(adjustedPrice(19.99, 'markdown', 15)).toBe(16.99);
    expect(adjustedPrice(10, 'markup', 0.5)).toBe(10.05);
  });

  it('refuses a missing price or a markdown to zero', () => {
    expect(() => adjustedPrice(NaN, 'markup', 10)).toThrow('no price');
    expect(() => adjustedPrice(10, 'markdown', 100)).toThrow('leaves no price');
  });

  it('writes both price columns', () => {
    expect(priceColumns(16.5)).toEqual({ startPrice: '16.50', startPriceNum: 16.5 });
  });
});
