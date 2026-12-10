import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ScraperBlockedError,
  assertNotBlocked,
  describeBlockedResponse,
} from '../../shared/scraper-block-detection.mjs';

function fakeResponse(status, headers = {}) {
  return { status: () => status, headers: () => headers };
}

test('describeBlockedResponse flags a cf-mitigated response at any status', () => {
  assert.equal(
    describeBlockedResponse(403, { 'cf-mitigated': 'challenge' }),
    '403 (blocked by Cloudflare: challenge)'
  );
  assert.equal(
    describeBlockedResponse(200, { 'cf-mitigated': 'challenge' }),
    '200 (blocked by Cloudflare: challenge)'
  );
});

test('describeBlockedResponse flags block statuses without the header', () => {
  for (const status of [403, 429, 503]) {
    assert.equal(describeBlockedResponse(status, {}), `${String(status)} (likely blocked)`);
  }
});

test('describeBlockedResponse leaves ordinary responses and site errors alone', () => {
  for (const status of [200, 301, 404, 500, 502]) {
    assert.equal(describeBlockedResponse(status, {}), null);
  }
  assert.equal(describeBlockedResponse(403, undefined), '403 (likely blocked)');
  assert.equal(describeBlockedResponse(200, { 'cf-mitigated': '' }), null);
});

test('assertNotBlocked throws ScraperBlockedError naming the source and url', () => {
  assert.throws(
    () =>
      assertNotBlocked(
        fakeResponse(403, { 'cf-mitigated': 'challenge' }),
        'https://example.test/search',
        'HLTB'
      ),
    (error) =>
      error instanceof ScraperBlockedError &&
      error.message ===
        'HLTB: 403 (blocked by Cloudflare: challenge) for https://example.test/search'
  );
});

test('assertNotBlocked accepts null and non-block responses', () => {
  assert.doesNotThrow(() => assertNotBlocked(null, 'https://example.test', 'Metacritic'));
  assert.doesNotThrow(() =>
    assertNotBlocked(fakeResponse(200), 'https://example.test', 'Metacritic')
  );
  assert.doesNotThrow(() =>
    assertNotBlocked(fakeResponse(404), 'https://example.test', 'Metacritic')
  );
});
