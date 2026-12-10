import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ScraperBlockedError,
  createBlockTracker,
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
    describeBlockedResponse(503, { 'cf-mitigated': 'challenge' }, { subRequest: true }),
    '503 (blocked by Cloudflare: challenge)'
  );
});

test('describeBlockedResponse flags 403 and 429 page navigations without the header', () => {
  assert.equal(describeBlockedResponse(403, {}), '403 (likely blocked)');
  assert.equal(describeBlockedResponse(429, undefined), '429 (likely blocked)');
});

test('describeBlockedResponse leaves outages, site errors and bare sub-request failures alone', () => {
  for (const status of [200, 301, 404, 500, 502, 503]) {
    assert.equal(describeBlockedResponse(status, {}), null);
  }
  // A logged-out user call or an ad request failing is not a block.
  assert.equal(describeBlockedResponse(403, {}, { subRequest: true }), null);
  assert.equal(describeBlockedResponse(429, {}, { subRequest: true }), null);
  assert.equal(describeBlockedResponse(200, { 'cf-mitigated': '' }), null);
});

test('createBlockTracker fails only when a block was seen and nothing was found', () => {
  const blocks = createBlockTracker('HLTB');
  assert.equal(blocks.noteResponse(null, 'https://example.test/'), false);
  assert.equal(blocks.noteResponse(fakeResponse(200), 'https://example.test/'), false);
  assert.doesNotThrow(() => blocks.throwIfNothingFound(0));

  assert.equal(
    blocks.noteResponse(
      fakeResponse(403, { 'cf-mitigated': 'challenge' }),
      'https://example.test/'
    ),
    true
  );
  // A later block doesn't replace the first reason.
  assert.equal(blocks.noteResponse(fakeResponse(429), 'https://example.test/search'), true);

  // A fallback that found results wins over the block.
  assert.doesNotThrow(() => blocks.throwIfNothingFound(3));
  assert.throws(
    () => blocks.throwIfNothingFound(0),
    (error) =>
      error instanceof ScraperBlockedError &&
      error.message === 'HLTB: 403 (blocked by Cloudflare: challenge) for https://example.test/'
  );
});

test('createBlockTracker ignores sub-request failures without cf-mitigated', () => {
  const blocks = createBlockTracker('HLTB');
  assert.equal(
    blocks.noteResponse(fakeResponse(403), 'https://example.test/api/user', { subRequest: true }),
    false
  );
  assert.doesNotThrow(() => blocks.throwIfNothingFound(0));
});
