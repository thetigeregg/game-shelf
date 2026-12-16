import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GameShelfApiClient, type FetchLike } from './api-client.js';

const config = {
  apiBaseUrl: 'https://example.test/api',
  clientToken: 'secret',
  requestTimeoutMs: 1000,
};

function fakeFetch(
  status: number,
  body: unknown
): { fetch: FetchLike; requests: { url: string; init: RequestInit | undefined }[] } {
  const requests: { url: string; init: RequestInit | undefined }[] = [];
  return {
    requests,
    fetch: (url, init) => {
      requests.push({ url, init });
      return Promise.resolve(new Response(JSON.stringify(body), { status }));
    },
  };
}

void test('pullSync posts the cursor with the client token', async () => {
  const fake = fakeFetch(200, { cursor: '5', changes: [] });
  const client = new GameShelfApiClient(config, fake.fetch);

  assert.deepEqual(await client.pullSync('3'), { cursor: '5', changes: [] });
  const [request] = fake.requests;
  assert.ok(request);
  const init = request.init ?? {};
  assert.equal(request.url, 'https://example.test/api/v1/sync/pull');
  assert.equal(init.method, 'POST');
  assert.equal(init.body, JSON.stringify({ cursor: '3' }));
  assert.equal((init.headers as Record<string, string>)['X-Game-Shelf-Client-Token'], 'secret');
});

void test('pullSync rejects a malformed body, a 401 and other errors', async () => {
  const messy = fakeFetch(200, {
    items: [
      'bad',
      { igdbGameId: 1, platformIgdbId: 6, similarity: 0.5 },
      { igdbGameId: '8', platformIgdbId: 6, similarity: 0.5 },
      {
        igdbGameId: '9',
        platformIgdbId: 6,
        similarity: 0.4,
        reasons: { summary: 3, sharedTokens: { genres: ['RPG', 4], themes: 'x' } },
      },
    ],
  });
  assert.deepEqual(
    await new GameShelfApiClient(config, messy.fetch).getSimilarGames('42', 6, 'BACKLOG', 5),
    [
      {
        igdbGameId: '8',
        platformIgdbId: 6,
        similarity: 0.5,
        reasons: { summary: '', sharedTokens: {} },
      },
      {
        igdbGameId: '9',
        platformIgdbId: 6,
        similarity: 0.4,
        reasons: { summary: '', sharedTokens: { genres: ['RPG'], themes: [] } },
      },
    ]
  );

  await assert.rejects(
    new GameShelfApiClient(config, fakeFetch(200, { nope: true }).fetch).pullSync('0'),
    /Unexpected sync pull response/
  );
  await assert.rejects(
    new GameShelfApiClient(config, fakeFetch(401, {}).fetch).pullSync('0'),
    /rejected the client token/
  );
  await assert.rejects(
    new GameShelfApiClient(config, fakeFetch(500, {}).fetch).pullSync('0'),
    /returned 500/
  );
});

void test('getTopRecommendations reads a ready ranking without sending the token', async () => {
  const fake = fakeFetch(200, { runtimeMode: 'SHORT', generatedAt: '2026-12-01', items: [] });
  const client = new GameShelfApiClient(config, fake.fetch);

  assert.deepEqual(await client.getTopRecommendations('BACKLOG', 'SHORT', 5), {
    status: 'READY',
    target: 'BACKLOG',
    runtimeMode: 'SHORT',
    generatedAt: '2026-12-01',
    items: [],
  });
  const [request] = fake.requests;
  assert.ok(request);
  assert.equal(
    request.url,
    'https://example.test/api/v1/recommendations/top?target=BACKLOG&runtimeMode=SHORT&limit=5'
  );
  assert.equal(request.init?.headers, undefined);
});

void test('getTopRecommendations falls back to the requested mode and a null date', async () => {
  const client = new GameShelfApiClient(config, fakeFetch(200, { items: [] }).fetch);
  const result = await client.getTopRecommendations('WISHLIST', 'LONG', 5);
  assert.equal(result.status, 'READY');
  assert.equal(result.runtimeMode, 'LONG');
  assert.equal(result.generatedAt, null);
});

void test('getTopRecommendations reports a queued rebuild and rejects a malformed body', async () => {
  const queued = new GameShelfApiClient(config, fakeFetch(202, { status: 'QUEUED' }).fetch);
  assert.equal((await queued.getTopRecommendations('BACKLOG', 'NEUTRAL', 5)).status, 'QUEUED');

  const malformed = new GameShelfApiClient(config, fakeFetch(200, { items: 'no' }).fetch);
  await assert.rejects(
    malformed.getTopRecommendations('BACKLOG', 'NEUTRAL', 5),
    /Unexpected recommendations response/
  );
});

void test('getCatalogGame reads the cached game-details endpoint', async () => {
  const fake = fakeFetch(200, {
    item: {
      title: ' Tunic ',
      platformOptions: [{ id: 130, name: 'Nintendo Switch' }, { id: 'x' }, 'bad'],
      releaseYear: 2022,
      genres: ['Adventure', ' ', 3],
      themes: 'not a list',
      summary: 'A fox.',
    },
  });
  const client = new GameShelfApiClient(config, fake.fetch);

  assert.deepEqual(await client.getCatalogGame('500'), {
    igdbGameId: '500',
    title: 'Tunic',
    platforms: [{ id: 130, name: 'Nintendo Switch' }],
    releaseYear: 2022,
    genres: ['Adventure'],
    themes: [],
    summary: 'A fox.',
  });
  assert.equal(fake.requests[0]?.url, 'https://example.test/api/v1/games/500');
  assert.equal(fake.requests[0]?.init?.headers, undefined);
});

void test('getCatalogGame returns null for a missing game or title and rejects other errors', async () => {
  assert.equal(
    await new GameShelfApiClient(config, fakeFetch(404, {}).fetch).getCatalogGame('1'),
    null
  );
  assert.equal(
    await new GameShelfApiClient(
      config,
      fakeFetch(200, { item: { title: '' } }).fetch
    ).getCatalogGame('1'),
    null
  );
  assert.equal(
    await new GameShelfApiClient(config, fakeFetch(200, { nope: true }).fetch).getCatalogGame('1'),
    null
  );
  const sparse = await new GameShelfApiClient(
    config,
    fakeFetch(200, { item: { title: 'Bare' } }).fetch
  ).getCatalogGame('1');
  assert.deepEqual(sparse, {
    igdbGameId: '1',
    title: 'Bare',
    platforms: [],
    releaseYear: null,
    genres: [],
    themes: [],
    summary: null,
  });
  await assert.rejects(
    new GameShelfApiClient(config, fakeFetch(500, {}).fetch).getCatalogGame('1'),
    /returned 500/
  );
});

void test('getSimilarGames reads the engine similar-games endpoint', async () => {
  const item = {
    igdbGameId: '700',
    platformIgdbId: 20,
    similarity: 0.7,
    reasons: { summary: 'Same series', sharedTokens: {} },
  };
  const fake = fakeFetch(200, { items: [item] });
  const client = new GameShelfApiClient(config, fake.fetch);

  assert.deepEqual(await client.getSimilarGames('42', 6, 'DISCOVERY', 15), [item]);
  assert.equal(
    fake.requests[0]?.url,
    'https://example.test/api/v1/recommendations/similar/42?target=DISCOVERY&platformIgdbId=6&limit=15'
  );

  const messy = fakeFetch(200, {
    items: [
      'bad',
      { igdbGameId: 1, platformIgdbId: 6, similarity: 0.5 },
      { igdbGameId: '8', platformIgdbId: 6, similarity: 0.5 },
      {
        igdbGameId: '9',
        platformIgdbId: 6,
        similarity: 0.4,
        reasons: { summary: 3, sharedTokens: { genres: ['RPG', 4], themes: 'x' } },
      },
    ],
  });
  assert.deepEqual(
    await new GameShelfApiClient(config, messy.fetch).getSimilarGames('42', 6, 'BACKLOG', 5),
    [
      {
        igdbGameId: '8',
        platformIgdbId: 6,
        similarity: 0.5,
        reasons: { summary: '', sharedTokens: {} },
      },
      {
        igdbGameId: '9',
        platformIgdbId: 6,
        similarity: 0.4,
        reasons: { summary: '', sharedTokens: { genres: ['RPG'], themes: [] } },
      },
    ]
  );

  await assert.rejects(
    new GameShelfApiClient(config, fakeFetch(200, { nope: true }).fetch).getSimilarGames(
      '42',
      6,
      'BACKLOG',
      1
    ),
    /Unexpected similar games response/
  );
});
