import { describe, expect, it } from 'vitest';
import { dropPriceWithUnknownSource, isKnownPriceSource } from './price-source.util';

describe('price-source.util', () => {
  it('knows only the current price sources', () => {
    expect(isKnownPriceSource('steam_store')).toBe(true);
    expect(isKnownPriceSource('playstation_store')).toBe(true);
    expect(isKnownPriceSource('nintendo_eshop')).toBe(true);
    expect(isKnownPriceSource('psprices')).toBe(false);
    expect(isKnownPriceSource(null)).toBe(false);
  });

  it('drops a whole price whose source is unknown', () => {
    const cleared = dropPriceWithUnknownSource({
      title: 'Game',
      priceSource: 'psprices',
      priceFetchedAt: '2026-01-01T00:00:00.000Z',
      priceAmount: 31.9,
      priceCurrency: 'CHF',
      priceRegularAmount: 39.9,
      priceDiscountPercent: 20,
      priceIsFree: false,
      priceUrl: 'https://psprices.com/region-ch/game/1/game',
    });

    expect(cleared).toEqual({
      title: 'Game',
      priceSource: null,
      priceFetchedAt: null,
      priceAmount: null,
      priceCurrency: null,
      priceRegularAmount: null,
      priceDiscountPercent: null,
      priceIsFree: null,
      priceUrl: null,
    });
  });

  it('returns other payloads unchanged', () => {
    const known = { priceSource: 'steam_store', priceAmount: 9.9 };
    const none = { priceSource: null, priceAmount: 9.9 };
    const missing = { priceAmount: 9.9 };

    expect(dropPriceWithUnknownSource(known)).toBe(known);
    expect(dropPriceWithUnknownSource(none)).toBe(none);
    expect(dropPriceWithUnknownSource(missing)).toBe(missing);
  });
});
