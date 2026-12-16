import type { PriceSource } from '../models/game.models';

const PRICE_SOURCES: readonly PriceSource[] = [
  'steam_store',
  'playstation_store',
  'nintendo_eshop',
];

const UNIFIED_PRICE_KEYS = [
  'priceSource',
  'priceFetchedAt',
  'priceAmount',
  'priceCurrency',
  'priceRegularAmount',
  'priceDiscountPercent',
  'priceIsFree',
  'priceUrl',
] as const;

export function isKnownPriceSource(value: unknown): value is PriceSource {
  return PRICE_SOURCES.includes(value as PriceSource);
}

/**
 * A price whose source the app doesn't know (e.g. the removed psprices) is dropped whole, so the
 * amount and link never show without a source. Other payloads are returned unchanged.
 */
export function dropPriceWithUnknownSource<T extends object>(payload: T): T {
  const source = (payload as { priceSource?: unknown }).priceSource;
  if (source === undefined || source === null || isKnownPriceSource(source)) {
    return payload;
  }

  const cleared = { ...payload } as Record<string, unknown>;
  for (const key of UNIFIED_PRICE_KEYS) {
    cleared[key] = null;
  }
  return cleared as unknown as T;
}
