import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isCheckTimeOnlyChange,
  PRICE_CHECK_SYNC_MAX_AGE_MS,
  shouldSyncPriceCheck,
} from './price-check-sync.js';

const KEYS = ['steamPriceFetchedAt', 'priceFetchedAt'] as const;
const NOW_MS = Date.parse('2026-12-16T12:00:00.000Z');

function fakePool(rows: Record<string, unknown>[]): {
  pool: Parameters<typeof shouldSyncPriceCheck>[0];
  calls: unknown[][];
} {
  const calls: unknown[][] = [];
  return {
    calls,
    pool: {
      query: ((sql: string, params: unknown[]) => {
        calls.push([sql.replace(/\s+/g, ' ').trim(), params]);
        return Promise.resolve({ rows });
      }) as unknown as Parameters<typeof shouldSyncPriceCheck>[0]['query'],
    },
  };
}

function params(previous: Record<string, unknown>, next: Record<string, unknown>) {
  return {
    entityKey: '960::6',
    previousPayload: previous,
    nextPayload: next,
    checkTimeKey: 'steamPriceFetchedAt',
    checkTimeKeys: KEYS,
    nowMs: NOW_MS,
  };
}

void test('isCheckTimeOnlyChange is true only when check-time fields alone differ', () => {
  const base = { priceAmount: 10, nested: { a: [1, 2] } };
  assert.equal(
    isCheckTimeOnlyChange(
      { ...base, steamPriceFetchedAt: 'a', priceFetchedAt: 'a' },
      { nested: { a: [1, 2] }, priceAmount: 10, steamPriceFetchedAt: 'b', priceFetchedAt: 'b' },
      KEYS
    ),
    true
  );
  // A check time added for the first time counts too.
  assert.equal(isCheckTimeOnlyChange(base, { ...base, steamPriceFetchedAt: 'b' }, KEYS), true);
  assert.equal(
    isCheckTimeOnlyChange(
      { ...base, steamPriceFetchedAt: 'a' },
      { ...base, priceAmount: 9, steamPriceFetchedAt: 'b' },
      KEYS
    ),
    false
  );
  assert.equal(isCheckTimeOnlyChange(base, { ...base, extra: null }, KEYS), false);
  assert.equal(isCheckTimeOnlyChange(base, { ...base }, KEYS), false);
});

void test('shouldSyncPriceCheck syncs any other change without reading the log', async () => {
  const { pool, calls } = fakePool([]);
  assert.equal(
    await shouldSyncPriceCheck(pool, params({ priceAmount: 10 }, { priceAmount: 9 })),
    true
  );
  assert.equal(calls.length, 0);
});

void test('shouldSyncPriceCheck skips a check-time change while the synced check is recent', async () => {
  const synced = new Date(NOW_MS - PRICE_CHECK_SYNC_MAX_AGE_MS + 60_000).toISOString();
  const { pool, calls } = fakePool([{ checked_at: synced }]);

  assert.equal(
    await shouldSyncPriceCheck(
      pool,
      params({ steamPriceFetchedAt: synced }, { steamPriceFetchedAt: 'now' })
    ),
    false
  );
  assert.equal(calls.length, 1);
  assert.match(
    String(calls[0]?.[0]),
    /FROM sync_events WHERE entity_type = 'game' AND entity_key = \$1 ORDER BY event_id DESC LIMIT 1/
  );
  assert.deepEqual(calls[0]?.[1], ['960::6', 'steamPriceFetchedAt']);
});

void test('shouldSyncPriceCheck syncs a check-time change once the synced check is a week old', async () => {
  const synced = new Date(NOW_MS - PRICE_CHECK_SYNC_MAX_AGE_MS).toISOString();
  const { pool } = fakePool([{ checked_at: synced }]);

  assert.equal(
    await shouldSyncPriceCheck(
      pool,
      params({ steamPriceFetchedAt: 'x' }, { steamPriceFetchedAt: 'y' })
    ),
    true
  );
});

void test('shouldSyncPriceCheck syncs when devices have no usable check time', async () => {
  const change = params({ steamPriceFetchedAt: 'x' }, { steamPriceFetchedAt: 'y' });
  assert.equal(await shouldSyncPriceCheck(fakePool([]).pool, change), true);
  assert.equal(await shouldSyncPriceCheck(fakePool([{ checked_at: null }]).pool, change), true);
  assert.equal(
    await shouldSyncPriceCheck(fakePool([{ checked_at: 'not a date' }]).pool, change),
    true
  );
});

void test('shouldSyncPriceCheck defaults to the current time', async () => {
  const recent = new Date(Date.now() - 60_000).toISOString();
  const { nowMs: _unused, ...change } = params(
    { steamPriceFetchedAt: 'x' },
    { steamPriceFetchedAt: 'y' }
  );
  assert.equal(await shouldSyncPriceCheck(fakePool([{ checked_at: recent }]).pool, change), false);
});
