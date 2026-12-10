import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getAgeSeconds,
  isAvailablePriceSnapshot,
  isPriceRetryDue,
  normalizeBooleanQuery,
  normalizeNumberOrNull,
  normalizePositiveInteger,
  normalizeTtlSeconds,
  readPriceRetryState,
  readReleaseYear,
} from './price-source-common.js';

const NOW_MS = Date.parse('2026-12-10T12:00:00.000Z');

function discoveryPayloadWaitingOn(retryKey: string): Record<string, unknown> {
  return {
    listType: 'discovery',
    enrichmentRetry: {
      // No failed attempts yet, so only the backoff decides, whatever the configured max.
      [retryKey]: {
        attempts: 0,
        lastTriedAt: '2026-12-10T11:00:00.000Z',
        nextTryAt: '2026-12-11T12:00:00.000Z',
      },
    },
  };
}

void test('isPriceRetryDue reads only the given store retry key', () => {
  const payload = discoveryPayloadWaitingOn('playstationStore');
  assert.equal(isPriceRetryDue(payload, NOW_MS, 'playstationStore'), false);
  assert.equal(isPriceRetryDue(payload, NOW_MS, 'nintendoEshop'), true);
  // Past the backoff, the same store is due again.
  assert.equal(
    isPriceRetryDue(payload, Date.parse('2026-12-12T00:00:00.000Z'), 'playstationStore'),
    true
  );
});

void test('isPriceRetryDue is always true outside discovery', () => {
  const payload = { ...discoveryPayloadWaitingOn('nintendoEshop'), listType: 'collection' };
  assert.equal(isPriceRetryDue(payload, NOW_MS, 'nintendoEshop'), true);
});

void test('readPriceRetryState tolerates a missing or malformed retry object', () => {
  assert.equal(readPriceRetryState({}, 'playstationStore'), null);
  assert.equal(readPriceRetryState({ enrichmentRetry: [] }, 'playstationStore'), null);
  assert.deepEqual(
    readPriceRetryState({ enrichmentRetry: { nintendoEshop: { attempts: 2 } } }, 'nintendoEshop'),
    { attempts: 2 }
  );
});

void test('readReleaseYear accepts integer and four-digit string years only', () => {
  assert.equal(readReleaseYear({ releaseYear: 2020 }), 2020);
  assert.equal(readReleaseYear({ releaseYear: ' 1998 ' }), 1998);
  assert.equal(readReleaseYear({ releaseYear: 2020.5 }), null);
  assert.equal(readReleaseYear({ releaseYear: '98' }), null);
  assert.equal(readReleaseYear({}), null);
});

void test('value normalizers', () => {
  assert.equal(normalizePositiveInteger(' 42 '), 42);
  assert.equal(normalizePositiveInteger('0'), null);
  assert.equal(normalizePositiveInteger(-3), null);
  assert.equal(normalizePositiveInteger('4.2'), null);
  assert.equal(normalizeNumberOrNull(' 19.99 '), 19.99);
  assert.equal(normalizeNumberOrNull(''), null);
  assert.equal(normalizeNumberOrNull(Number.NaN), null);
  assert.equal(normalizeBooleanQuery(' YES '), true);
  assert.equal(normalizeBooleanQuery('0'), false);
  assert.equal(normalizeBooleanQuery(undefined), false);
});

void test('cache TTL and age helpers', () => {
  assert.equal(normalizeTtlSeconds(60, 120, 180), 60);
  assert.equal(normalizeTtlSeconds(undefined, 120, 180), 120);
  assert.equal(normalizeTtlSeconds(0, 0, 180), 180);
  assert.equal(getAgeSeconds('2026-12-10T11:59:00.000Z', NOW_MS), 60);
  assert.equal(getAgeSeconds('2026-12-10T12:01:00.000Z', NOW_MS), 0);
  assert.equal(getAgeSeconds('not a date', NOW_MS), Number.POSITIVE_INFINITY);
});

void test('isAvailablePriceSnapshot needs an amount or a free game', () => {
  assert.equal(isAvailablePriceSnapshot({ amount: 0, isFree: null }), true);
  assert.equal(isAvailablePriceSnapshot({ amount: null, isFree: true }), true);
  assert.equal(isAvailablePriceSnapshot({ amount: null, isFree: false }), false);
});
