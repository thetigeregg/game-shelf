import test from 'node:test';
import assert from 'node:assert/strict';
import {
  __testables,
  handleRequest,
  normalizeIgdbGame,
  normalizeIgdbReleaseDates,
  normalizeIgdbSeries,
  rankSeriesSearchResults,
  resetCaches,
} from '../src/index.mjs';

const env = {
  TWITCH_CLIENT_ID: 'client-id',
  TWITCH_CLIENT_SECRET: 'client-secret',
  THEGAMESDB_API_KEY: 'thegamesdb-key',
};

function createFetchStub({
  igdbStatus = 200,
  igdbBody = [],
  igdbHeaders = {},
  igdbResponses = null,
  igdbPlatformsStatus = 200,
  igdbPlatformsBody = [],
  websiteTypesStatus = 200,
  websiteTypesBody = [],
  tokenStatus = 200,
  theGamesDbStatus = 200,
  theGamesDbBody = null,
}) {
  const calls = {
    token: 0,
    igdb: 0,
    igdbBodies: [],
    igdbPlatforms: 0,
    igdbPlatformBodies: [],
    websiteTypeBodies: [],
    websiteTypes: 0,
    theGamesDb: 0,
    theGamesDbUrls: [],
  };

  const stub = async (url, options = {}) => {
    const normalizedUrl = String(url);

    if (normalizedUrl.startsWith('https://id.twitch.tv/oauth2/token')) {
      calls.token += 1;

      if (tokenStatus !== 200) {
        return new Response(JSON.stringify({ error: 'token_failed' }), { status: tokenStatus });
      }

      return new Response(JSON.stringify({ access_token: 'abc123', expires_in: 3600 }), {
        status: 200,
      });
    }

    if (normalizedUrl === 'https://api.igdb.com/v4/games') {
      calls.igdb += 1;
      calls.igdbBodies.push(typeof options.body === 'string' ? options.body : '');

      if (Array.isArray(igdbResponses) && igdbResponses.length > 0) {
        const responseConfig =
          igdbResponses[calls.igdb - 1] ?? igdbResponses[igdbResponses.length - 1];
        return new Response(JSON.stringify(responseConfig?.body ?? []), {
          status: responseConfig?.status ?? 200,
          headers: responseConfig?.headers ?? {},
        });
      }

      return new Response(JSON.stringify(igdbBody), { status: igdbStatus, headers: igdbHeaders });
    }

    if (normalizedUrl === 'https://api.igdb.com/v4/platforms') {
      calls.igdbPlatforms += 1;
      calls.igdbPlatformBodies.push(typeof options.body === 'string' ? options.body : '');
      return new Response(JSON.stringify(igdbPlatformsBody), { status: igdbPlatformsStatus });
    }

    if (normalizedUrl === 'https://api.igdb.com/v4/website_types') {
      calls.websiteTypes += 1;
      calls.websiteTypeBodies.push(typeof options.body === 'string' ? options.body : '');
      return new Response(JSON.stringify(websiteTypesBody), { status: websiteTypesStatus });
    }

    if (normalizedUrl.startsWith('https://api.thegamesdb.net/v1.1/Games/ByGameName')) {
      calls.theGamesDb += 1;
      calls.theGamesDbUrls.push(normalizedUrl);

      if (theGamesDbStatus !== 200) {
        return new Response(JSON.stringify({ error: 'thegamesdb_failed' }), {
          status: theGamesDbStatus,
        });
      }

      return new Response(
        JSON.stringify(
          theGamesDbBody ?? { data: { games: [] }, include: { boxart: { data: {} } } }
        ),
        { status: 200 }
      );
    }

    throw new Error(`Unexpected URL: ${url}`);
  };

  return { stub, calls };
}

test('normalizeIgdbGame maps IGDB payload to app shape', () => {
  const normalized = normalizeIgdbGame({
    id: 42,
    name: 'Super Mario Odyssey',
    first_release_date: 1508457600,
    cover: { image_id: 'abc123' },
    screenshots: [
      { id: 7, image_id: 'shot123', width: '1280', height: '720' },
      { image_id: '   ' },
    ],
    platforms: [{ name: 'Nintendo Switch' }],
  });

  assert.deepEqual(normalized, {
    igdbGameId: '42',
    externalId: '42',
    title: 'Super Mario Odyssey',
    coverUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/abc123.jpg',
    coverSource: 'igdb',
    storyline: null,
    summary: null,
    gameType: null,
    similarGameIgdbIds: [],
    collections: [],
    collectionIds: [],
    developers: [],
    publishers: [],
    franchises: [],
    genres: [],
    themes: [],
    themeIds: [],
    keywords: [],
    keywordIds: [],
    steamAppId: null,
    screenshots: [
      {
        id: 7,
        imageId: 'shot123',
        url: 'https://images.igdb.com/igdb/image/upload/t_720p/shot123.jpg',
        width: 1280,
        height: 720,
      },
    ],
    videos: [],
    platforms: ['Nintendo Switch'],
    platformOptions: [{ id: null, name: 'Nintendo Switch' }],
    platform: 'Nintendo Switch',
    platformIgdbId: null,
    releaseDates: [],
    releaseDate: '2017-10-20T00:00:00.000Z',
    releaseYear: 2017,
  });
});

test('normalizeIgdbReleaseDates maps IGDB categories to markers and precision', () => {
  const normalized = normalizeIgdbReleaseDates([
    { category: 0, platform: 167, y: 2026, m: 11, d: 19 },
    { category: 1, platform: 48, y: 2026, m: 11 },
    { category: 2, platform: 6, y: 2027 },
    { category: 3, platform: 130, y: 2028 },
    { category: 7, platform: 169, y: 2029 },
    { category: 0, platform: null, y: 2026, m: 1, d: 1 },
  ]);

  assert.deepEqual(normalized, [
    { platformIgdbId: 167, precision: 'day', marker: '2026-11-19' },
    { platformIgdbId: 48, precision: 'month', marker: '2026-11' },
    { platformIgdbId: 6, precision: 'year', marker: '2027' },
    { platformIgdbId: 130, precision: 'quarter', marker: '2028-Q1' },
    { platformIgdbId: 169, precision: 'unknown', marker: null },
  ]);
});

test('normalizeIgdbGame defaults missing game id to empty identifiers', () => {
  const normalized = normalizeIgdbGame({
    name: 'Untitled Prototype',
    platforms: [{ id: 6, name: 'PC (Microsoft Windows)' }],
  });

  assert.equal(normalized.igdbGameId, '');
  assert.equal(normalized.externalId, '');
});

test('returns 400 for short query', async () => {
  resetCaches();

  const response = await handleRequest(
    new Request('https://worker.example/v1/games/search?q=m'),
    env,
    async () => new Response('{}', { status: 200 })
  );

  assert.equal(response.status, 400);
});

test('throws when handleRequest receives a non-object options argument', async () => {
  resetCaches();

  await assert.rejects(
    handleRequest(
      new Request('https://worker.example/v1/games/search?q=halo'),
      env,
      async () => new Response(JSON.stringify([]), { status: 200 }),
      () => Date.now()
    ),
    /handleRequest options must be an object/
  );
});

test('returns IGDB metadata without TheGamesDB lookup during game search', async () => {
  resetCaches();

  const { stub, calls } = createFetchStub({
    igdbBody: [
      {
        id: 99,
        name: 'Mario Kart 8 Deluxe',
        first_release_date: 1488499200,
        cover: { image_id: 'xyz987' },
        platforms: [{ id: 130, name: 'Nintendo Switch' }],
      },
    ],
  });

  const response = await handleRequest(
    new Request('https://worker.example/v1/games/search?q=mario'),
    env,
    stub
  );

  assert.equal(response.status, 200);

  const payload = await response.json();
  assert.equal(payload.items.length, 1);
  assert.equal(payload.items[0].igdbGameId, '99');
  assert.equal(payload.items[0].title, 'Mario Kart 8 Deluxe');
  assert.deepEqual(payload.items[0].platforms, ['Nintendo Switch']);
  assert.deepEqual(payload.items[0].platformOptions, [{ id: 130, name: 'Nintendo Switch' }]);
  assert.equal(payload.items[0].platformIgdbId, 130);
  assert.equal(
    payload.items[0].coverUrl,
    'https://images.igdb.com/igdb/image/upload/t_cover_big/xyz987.jpg'
  );
  assert.equal(payload.items[0].coverSource, 'igdb');
  assert.equal(calls.theGamesDb, 0);
  assert.equal(calls.igdbBodies[0].includes('sort total_rating_count desc;'), false);
  assert.equal(calls.igdbBodies[0].includes('websites.type,websites.category,websites.url'), true);
  assert.equal(calls.igdbBodies[0].includes('external_games.'), false);
});

test('normalizeIgdbGame extracts steam app id from websites', () => {
  const normalized = normalizeIgdbGame({
    id: 123,
    name: 'Steam Test',
    websites: [{ type: 13, url: 'https://store.steampowered.com/app/3764200/' }],
  });

  assert.equal(normalized.steamAppId, 3764200);
});

test('normalizeIgdbGame builds websites from website rows', () => {
  const normalized = normalizeIgdbGame(
    {
      id: 124,
      name: 'Websites',
      websites: [
        {
          type: 13,
          url: 'https://store.steampowered.com/app/480/Spacewar/',
        },
        {
          url: 'https://www.xbox.com/en-US/games/store/test-game/9NBLGGH12345',
          trusted: true,
        },
        {
          category: 17,
          url: 'https://www.gog.com/en/game/test_game',
          trusted: true,
        },
      ],
    },
    {
      websiteTypeNames: new Map([
        [13, 'Steam'],
        [17, 'gog'],
      ]),
    }
  );

  assert.deepEqual(normalized.websites, [
    {
      provider: 'steam',
      providerLabel: 'Steam',
      url: 'https://store.steampowered.com/app/480',
      typeId: 13,
      typeName: 'Steam',
      trusted: null,
    },
    {
      provider: 'xbox',
      providerLabel: 'Xbox',
      url: 'https://www.xbox.com/en-US/games/store/test-game/9NBLGGH12345',
      typeId: null,
      typeName: null,
      trusted: true,
    },
    {
      provider: 'gog',
      providerLabel: 'GOG',
      url: 'https://www.gog.com/en/game/test_game',
      typeId: 17,
      typeName: 'gog',
      trusted: true,
    },
  ]);
  assert.equal(normalized.steamAppId, 480);
});

test('normalizeIgdbGame preserves non-store website types when urls are valid', () => {
  const normalized = normalizeIgdbGame(
    {
      id: 125,
      name: 'All Websites',
      websites: [
        {
          type: 1,
          url: 'https://www.residentevil.com/requiem/en-us/',
          trusted: false,
        },
        {
          type: 3,
          url: 'https://en.wikipedia.org/wiki/Resident_Evil_Requiem',
          trusted: true,
        },
        {
          type: 14,
          url: 'https://www.reddit.com/r/GTA6/',
          trusted: true,
        },
      ],
    },
    {
      websiteTypeNames: new Map([
        [1, 'Official Website'],
        [3, 'Wikipedia'],
        [14, 'Subreddit'],
      ]),
    }
  );

  assert.deepEqual(normalized.websites, [
    {
      provider: null,
      providerLabel: null,
      url: 'https://www.residentevil.com/requiem/en-us/',
      typeId: 1,
      typeName: 'Official Website',
      trusted: false,
    },
    {
      provider: null,
      providerLabel: null,
      url: 'https://en.wikipedia.org/wiki/Resident_Evil_Requiem',
      typeId: 3,
      typeName: 'Wikipedia',
      trusted: true,
    },
    {
      provider: null,
      providerLabel: null,
      url: 'https://www.reddit.com/r/GTA6/',
      typeId: 14,
      typeName: 'Subreddit',
      trusted: true,
    },
  ]);
});

test('normalizeIgdbGame maps and deduplicates themes and keywords', () => {
  const normalized = normalizeIgdbGame({
    id: 999,
    name: 'Sample',
    themes: [
      { id: 5, name: ' Action ' },
      { id: 5, name: 'Action' },
      { id: -1, name: '' },
    ],
    keywords: [
      { id: 77, name: ' Hero ' },
      { id: 77, name: 'Hero' },
      { id: null, name: '' },
    ],
  });

  assert.deepEqual(normalized.themes, ['Action']);
  assert.deepEqual(normalized.themeIds, [5]);
  assert.deepEqual(normalized.keywords, ['Hero']);
  assert.deepEqual(normalized.keywordIds, [77]);
});

test('normalizeIgdbGame maps series names and ids in matching order', () => {
  const normalized = normalizeIgdbGame({
    id: 1000,
    name: 'Metal Gear Solid',
    collections: [
      { id: 12, name: ' Metal Gear ' },
      { id: 12, name: 'Metal Gear' },
      { id: 340, name: 'Metal Gear Solid' },
      { id: 0, name: '' },
    ],
  });

  assert.deepEqual(normalized.collections, ['Metal Gear', 'Metal Gear Solid']);
  assert.deepEqual(normalized.collectionIds, [12, 340]);
});

test('applies platform filter to IGDB game search when platformIgdbId is provided', async () => {
  resetCaches();

  const { stub, calls } = createFetchStub({
    igdbBody: [],
  });

  const response = await handleRequest(
    new Request('https://worker.example/v1/games/search?q=mario&platformIgdbId=130'),
    env,
    stub
  );

  assert.equal(response.status, 200);
  // Platform-filtered search, unfiltered search, then the name-match fallback (no results).
  assert.equal(calls.igdb, 3);
  assert.equal(calls.igdbBodies[0].includes('where platforms = (130);'), true);
  assert.equal(calls.igdbBodies[1].includes('where platforms = (130);'), false);
  assert.equal(calls.igdbBodies[2].includes('where name ~ *"mario"*'), true);
});

test('sanitizes semicolons in search query before building IGDB body', async () => {
  resetCaches();

  const { stub, calls } = createFetchStub({
    igdbBody: [],
  });

  const response = await handleRequest(
    new Request('https://worker.example/v1/games/search?q=metal%20gear%3B%20solid'),
    env,
    stub
  );

  assert.equal(response.status, 200);
  assert.equal(calls.igdb, 2);
  assert.equal(calls.igdbBodies[0].includes('search "metal gear solid";'), true);
  assert.equal(calls.igdbBodies[1].includes('where name ~ *"metal gear solid"*'), true);
});

test('demotes remakes/remasters below their original game when both are in results', async () => {
  resetCaches();

  const { stub } = createFetchStub({
    igdbBody: [
      {
        id: 201,
        name: 'Epic Mickey: Rebrushed',
        first_release_date: 1725321600,
        cover: { image_id: 'remake-cover' },
        platforms: [{ id: 130, name: 'Nintendo Switch' }],
        total_rating_count: 99,
        category: 8,
        version_parent: 200,
      },
      {
        id: 200,
        name: 'Epic Mickey',
        first_release_date: 1286150400,
        cover: { image_id: 'original-cover' },
        platforms: [{ id: 6, name: 'Wii' }],
        total_rating_count: 10,
        category: 0,
      },
    ],
  });

  const response = await handleRequest(
    new Request('https://worker.example/v1/games/search?q=epic%20mickey'),
    env,
    stub
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.items.length, 2);
  assert.equal(payload.items[0].igdbGameId, '200');
  assert.equal(payload.items[0].title, 'Epic Mickey');
  assert.equal(payload.items[1].igdbGameId, '201');
  assert.equal(payload.items[1].title, 'Epic Mickey: Rebrushed');
});

test('falls back to reduced IGDB fields when first search variant fails', async () => {
  resetCaches();

  const { stub, calls } = createFetchStub({
    igdbResponses: [
      { status: 400, body: { message: 'Invalid field "total_rating_count"' } },
      {
        status: 200,
        body: [
          {
            id: 500,
            name: 'The Legend of Zelda',
            first_release_date: 522547200,
            cover: { image_id: 'zelda-cover' },
            platforms: [{ id: 18, name: 'NES' }],
            follows: 777,
            category: 0,
          },
        ],
      },
    ],
  });

  const response = await handleRequest(
    new Request('https://worker.example/v1/games/search?q=zelda'),
    env,
    stub
  );

  assert.equal(response.status, 200);
  assert.equal(calls.igdb, 2);
  assert.equal(calls.igdbBodies[0].includes('sort '), false);
  assert.equal(calls.igdbBodies[1].includes('sort '), false);

  const payload = await response.json();
  assert.equal(payload.items.length, 1);
  assert.equal(payload.items[0].igdbGameId, '500');
  assert.equal(payload.items[0].title, 'The Legend of Zelda');
});

test('reuses cached token between requests', async () => {
  resetCaches();

  const { stub, calls } = createFetchStub({ igdbBody: [] });
  const now = () => Date.UTC(2026, 0, 1, 0, 0, 0);

  await handleRequest(new Request('https://worker.example/v1/games/search?q=mario'), env, stub, {
    now,
  });
  await handleRequest(new Request('https://worker.example/v1/games/search?q=zelda'), env, stub, {
    now,
  });

  assert.equal(calls.token, 1);
  // Each empty search also runs the name-match fallback.
  assert.equal(calls.igdb, 4);
});

test('returns IGDB platform filters and caches the platform response', async () => {
  resetCaches();

  const { stub, calls } = createFetchStub({
    igdbPlatformsBody: [
      { id: 130, name: 'Nintendo Switch' },
      { id: 6, name: 'PC (Microsoft Windows)' },
    ],
  });
  const now = () => Date.UTC(2026, 0, 1, 0, 0, 0);

  const first = await handleRequest(new Request('https://worker.example/v1/platforms'), env, stub, {
    now,
  });

  const second = await handleRequest(
    new Request('https://worker.example/v1/platforms'),
    env,
    stub,
    { now }
  );

  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(calls.token, 1);
  assert.equal(calls.igdbPlatforms, 1);
  assert.equal(calls.igdbPlatformBodies[0].includes('fields id,name;'), true);

  const payload = await first.json();
  assert.deepEqual(payload.items, [
    { id: 130, name: 'Nintendo Switch' },
    { id: 6, name: 'PC (Microsoft Windows)' },
  ]);
});

test('maps upstream errors to safe 502 response', async () => {
  resetCaches();

  const { stub } = createFetchStub({ igdbStatus: 500, igdbBody: { error: 'boom' } });

  const response = await handleRequest(
    new Request('https://worker.example/v1/games/search?q=halo'),
    env,
    stub
  );

  assert.equal(response.status, 502);
  const payload = await response.json();
  assert.equal(payload.error, 'Unable to fetch game data.');
});

test('returns 429 with Retry-After when IGDB upstream is rate limited and applies shared cooldown', async () => {
  resetCaches();

  const { stub, calls } = createFetchStub({
    igdbStatus: 429,
    igdbBody: { error: 'too many requests' },
    igdbHeaders: { 'Retry-After': '15' },
  });

  let nowMs = Date.UTC(2026, 0, 1, 0, 0, 0);
  const now = () => nowMs;

  const first = await handleRequest(
    new Request('https://worker.example/v1/games/search?q=halo'),
    env,
    stub,
    { now }
  );

  assert.equal(first.status, 429);
  assert.equal(first.headers.get('Retry-After'), '20');
  const firstPayload = await first.json();
  assert.equal(firstPayload.error, 'Rate limit exceeded. Retry after 20s.');

  nowMs += 1_000;

  const second = await handleRequest(
    new Request('https://worker.example/v1/games/123'),
    env,
    stub,
    { now }
  );

  assert.equal(second.status, 429);
  assert.equal(second.headers.get('Retry-After'), '19');
  assert.equal(calls.igdb, 1);
});

test('returns normalized game metadata for IGDB id endpoint', async () => {
  resetCaches();

  const { stub, calls } = createFetchStub({
    igdbBody: [
      {
        id: 321,
        name: 'Super Metroid',
        first_release_date: 775353600,
        cover: { image_id: 'supermetroid-cover' },
        platforms: [{ id: 19, name: 'SNES' }],
      },
    ],
  });

  const response = await handleRequest(
    new Request('https://worker.example/v1/games/321'),
    env,
    stub
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.item.igdbGameId, '321');
  assert.equal(payload.item.title, 'Super Metroid');
  assert.equal(payload.item.coverSource, 'igdb');
  assert.equal(
    payload.item.coverUrl,
    'https://images.igdb.com/igdb/image/upload/t_cover_big/supermetroid-cover.jpg'
  );
  assert.equal(calls.theGamesDb, 0);
});

test('falls back to accent-folded IGDB query when the original query returns no results', async () => {
  resetCaches();

  const { stub, calls } = createFetchStub({
    igdbResponses: [
      { status: 200, body: [] },
      {
        status: 200,
        body: [
          {
            id: 4512,
            name: 'Einhänder',
            first_release_date: 888451200,
            cover: { image_id: 'einhander-cover' },
            platforms: [{ id: 7, name: 'PlayStation' }],
          },
        ],
      },
    ],
  });

  const response = await handleRequest(
    new Request('https://worker.example/v1/games/search?q=Einh%C3%A4nder'),
    env,
    stub
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.items.length, 1);
  assert.equal(payload.items[0].title, 'Einhänder');
  assert.equal(calls.igdb, 2);
  assert.equal(calls.igdbBodies[0].includes('search "Einhänder";'), true);
  assert.equal(calls.igdbBodies[1].includes('search "Einhander";'), true);
});

test('merges accent-folded IGDB query results when the original query returns non-matching entries', async () => {
  resetCaches();

  const { stub, calls } = createFetchStub({
    igdbResponses: [
      {
        status: 200,
        body: [
          {
            id: 999001,
            name: 'Einhänder Preview Disc',
            first_release_date: 888451200,
            platforms: [{ id: 7, name: 'PlayStation' }],
          },
        ],
      },
      {
        status: 200,
        body: [
          {
            id: 4512,
            name: 'Einhänder',
            first_release_date: 888451200,
            cover: { image_id: 'einhander-cover' },
            platforms: [{ id: 7, name: 'PlayStation' }],
          },
        ],
      },
    ],
  });

  const response = await handleRequest(
    new Request('https://worker.example/v1/games/search?q=einh%C3%A4nder'),
    env,
    stub
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.items.length, 2);
  assert.equal(
    payload.items.some((item) => item.title === 'Einhänder'),
    true
  );
  assert.equal(calls.igdb, 2);
  assert.equal(calls.igdbBodies[0].includes('search "einhänder";'), true);
  assert.equal(calls.igdbBodies[1].includes('search "einhander";'), true);
});

test('retries IGDB search without platform filter when filtered umlaut query returns no results', async () => {
  resetCaches();

  const { stub, calls } = createFetchStub({
    igdbResponses: [
      { status: 200, body: [] },
      { status: 200, body: [] },
      { status: 200, body: [] },
      {
        status: 200,
        body: [
          {
            id: 4512,
            name: 'Einhänder',
            first_release_date: 888451200,
            cover: { image_id: 'einhander-cover' },
            platforms: [{ id: 7, name: 'PlayStation' }],
          },
        ],
      },
    ],
  });

  const response = await handleRequest(
    new Request('https://worker.example/v1/games/search?q=einh%C3%A4nder&platformIgdbId=7'),
    env,
    stub
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.items.length, 1);
  assert.equal(payload.items[0].title, 'Einhänder');
  assert.equal(calls.igdb, 4);
  assert.equal(calls.igdbBodies[0].includes('where platforms = (7);'), true);
  assert.equal(calls.igdbBodies[1].includes('where platforms = (7);'), true);
  assert.equal(calls.igdbBodies[2].includes('where platforms = (7);'), false);
  assert.equal(calls.igdbBodies[3].includes('where platforms = (7);'), false);
  assert.equal(calls.igdbBodies[3].includes('search "einhander";'), true);
});

test('falls back to an IGDB name match when search misses a game, closest title first', async () => {
  resetCaches();

  const { stub, calls } = createFetchStub({
    igdbResponses: [
      { status: 200, body: [] },
      { status: 200, body: [] },
      {
        status: 200,
        body: [
          {
            id: 379928,
            name: 'Pokémon Super Mystery Dungeon: Echoes of Yesterday',
            platforms: [{ id: 6, name: 'PC (Microsoft Windows)' }],
          },
          {
            id: 10906,
            name: 'Pokémon Super Mystery Dungeon',
            platforms: [{ id: 37, name: 'Nintendo 3DS' }],
          },
        ],
      },
    ],
  });

  const response = await handleRequest(
    new Request(
      'https://worker.example/v1/games/search?q=Pok%C3%A9mon%20Super%20Mystery%20Dungeon'
    ),
    env,
    stub
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.deepEqual(
    payload.items.map((item) => item.igdbGameId),
    ['10906', '379928']
  );
  assert.equal(calls.igdb, 3);
  assert.equal(calls.igdbBodies[0].includes('search "Pokémon Super Mystery Dungeon";'), true);
  assert.equal(calls.igdbBodies[1].includes('search "Pokemon Super Mystery Dungeon";'), true);
  assert.equal(calls.igdbBodies[2].includes('search '), false);
  assert.equal(
    calls.igdbBodies[2].includes(
      'where name ~ *"Pokémon Super Mystery Dungeon"* | alternative_names.name ~ *"Pokémon Super Mystery Dungeon"*;'
    ),
    true
  );
  assert.equal(calls.igdbBodies[2].includes('limit 50;'), true);
});

test('name match also tries known accented spellings of unaccented words', async () => {
  resetCaches();

  const { stub, calls } = createFetchStub({
    igdbResponses: [
      { status: 200, body: [] },
      {
        status: 200,
        body: [{ id: 66028, name: 'Pokémon Puzzle Collection', platforms: [] }],
      },
    ],
  });

  const response = await handleRequest(
    new Request('https://worker.example/v1/games/search?q=POKEMON%20Puzzle%20Collection'),
    env,
    stub
  );

  assert.equal(response.status, 200);
  assert.deepEqual(
    (await response.json()).items.map((item) => item.igdbGameId),
    ['66028']
  );
  assert.equal(calls.igdb, 2);
  assert.equal(
    calls.igdbBodies[1].includes(
      'where name ~ *"POKEMON Puzzle Collection"* | alternative_names.name ~ *"POKEMON Puzzle Collection"* | name ~ *"pokémon Puzzle Collection"*;'
    ),
    true
  );
});

test('name match swaps every known unaccented word in the query', async () => {
  resetCaches();

  const { stub, calls } = createFetchStub({ igdbBody: [] });

  await handleRequest(
    new Request('https://worker.example/v1/games/search?q=Pokemon%20Cafe%20ReMix'),
    env,
    stub
  );

  assert.equal(calls.igdb, 2);
  assert.equal(calls.igdbBodies[1].includes('| name ~ *"pokémon café ReMix"*;'), true);
});

test('name match adds no accented spelling when no known word is present', async () => {
  resetCaches();

  const { stub, calls } = createFetchStub({ igdbBody: [] });

  // "pokemonlike" is not the word "pokemon", so nothing is swapped.
  await handleRequest(
    new Request('https://worker.example/v1/games/search?q=pokemonlike%20quest'),
    env,
    stub
  );

  assert.equal(calls.igdb, 2);
  assert.equal(
    calls.igdbBodies[1].includes(
      'where name ~ *"pokemonlike quest"* | alternative_names.name ~ *"pokemonlike quest"*;'
    ),
    true
  );
});

test('puts name-match results ahead of search results that do not contain the query', async () => {
  resetCaches();

  const { stub, calls } = createFetchStub({
    igdbResponses: [
      {
        status: 200,
        body: [
          { id: 1, name: 'Pokémon Puzzle League', platforms: [] },
          { id: 66027, name: 'Pokémon Puzzle Collection Vol. 2', platforms: [] },
        ],
      },
      {
        status: 200,
        body: [
          { id: 66027, name: 'Pokémon Puzzle Collection Vol. 2', platforms: [] },
          { id: 66028, name: 'Pokémon Puzzle Collection', platforms: [] },
        ],
      },
    ],
  });

  const response = await handleRequest(
    new Request('https://worker.example/v1/games/search?q=puzzle%20collection%20volume'),
    env,
    stub
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(calls.igdb, 2);
  // Name-match results first (deduplicated against search), then the rest of search.
  assert.deepEqual(
    payload.items.map((item) => item.igdbGameId),
    ['66027', '66028', '1']
  );
});

test('skips the name-match fallback when a search result contains the query', async () => {
  resetCaches();

  const { stub, calls } = createFetchStub({
    igdbBody: [{ id: 7346, name: 'Super Mario Odyssey', platforms: [] }],
  });

  const response = await handleRequest(
    new Request('https://worker.example/v1/games/search?q=MARIO'),
    env,
    stub
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.items.length, 1);
  assert.equal(calls.igdb, 1);
});

test('skips the name-match fallback for queries shorter than three characters', async () => {
  resetCaches();

  const { stub, calls } = createFetchStub({ igdbBody: [] });

  const response = await handleRequest(
    new Request('https://worker.example/v1/games/search?q=ff'),
    env,
    stub
  );

  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).items, []);
  assert.equal(calls.igdb, 1);
});

test('keeps search results when the name-match fallback fails', async () => {
  resetCaches();

  const { stub, calls } = createFetchStub({
    igdbResponses: [
      { status: 200, body: [{ id: 1, name: 'Unrelated Game', platforms: [] }] },
      { status: 500, body: { error: 'boom' } },
    ],
  });

  const response = await handleRequest(
    new Request('https://worker.example/v1/games/search?q=zelda'),
    env,
    stub
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.deepEqual(
    payload.items.map((item) => item.igdbGameId),
    ['1']
  );
  assert.equal(calls.igdb, 2);
});

test('keeps search results when the name-match fallback is rate limited', async () => {
  resetCaches();

  const { stub } = createFetchStub({
    igdbResponses: [
      { status: 200, body: [{ id: 1, name: 'Unrelated Game', platforms: [] }] },
      { status: 429, body: { error: 'rate_limited' }, headers: { 'Retry-After': '5' } },
    ],
  });

  const response = await handleRequest(
    new Request('https://worker.example/v1/games/search?q=zelda'),
    env,
    stub
  );

  assert.equal(response.status, 200);
  assert.deepEqual(
    (await response.json()).items.map((item) => item.igdbGameId),
    ['1']
  );
});

test('returns 429 when search is empty and the name-match fallback is rate limited', async () => {
  resetCaches();

  const { stub } = createFetchStub({
    igdbResponses: [
      { status: 200, body: [] },
      { status: 429, body: { error: 'rate_limited' }, headers: { 'Retry-After': '5' } },
    ],
  });

  const response = await handleRequest(
    new Request('https://worker.example/v1/games/search?q=zelda'),
    env,
    stub
  );

  assert.equal(response.status, 429);
  assert.equal(response.headers.has('Retry-After'), true);
});

test('returns 404 when IGDB id endpoint has no matching game', async () => {
  resetCaches();

  const { stub } = createFetchStub({ igdbBody: [] });

  const response = await handleRequest(
    new Request('https://worker.example/v1/games/999999'),
    env,
    stub
  );

  assert.equal(response.status, 404);
  const payload = await response.json();
  assert.equal(payload.error, 'Game not found.');
});

function createSeriesFetchStub({ collectionsBody = [], gamesBody = [], gamesStatus = 200 }) {
  const calls = { collectionBodies: [], gameBodies: [] };
  const stub = async (url, options = {}) => {
    const normalizedUrl = String(url);
    const body = typeof options.body === 'string' ? options.body : '';

    if (normalizedUrl.startsWith('https://id.twitch.tv/oauth2/token')) {
      return new Response(JSON.stringify({ access_token: 'abc123', expires_in: 3600 }), {
        status: 200,
      });
    }

    if (normalizedUrl === 'https://api.igdb.com/v4/collections') {
      calls.collectionBodies.push(body);
      return new Response(JSON.stringify(collectionsBody), { status: 200 });
    }

    if (normalizedUrl === 'https://api.igdb.com/v4/games') {
      calls.gameBodies.push(body);
      return new Response(JSON.stringify(gamesBody), { status: gamesStatus });
    }

    throw new Error(`Unexpected URL: ${normalizedUrl}`);
  };

  return { stub, calls };
}

test('returns every game of a series in release order for the series endpoint', async () => {
  resetCaches();

  const { stub, calls } = createSeriesFetchStub({
    collectionsBody: [{ id: 12, name: ' Metal Gear ' }],
    gamesBody: [
      {
        id: 380,
        name: 'Metal Gear Solid 2: Sons of Liberty',
        first_release_date: 1005609600,
        cover: { image_id: 'mgs2' },
        game_type: { type: 'Main Game' },
      },
      {
        id: 375,
        name: 'Metal Gear Solid',
        first_release_date: 905990400,
        cover: { image_id: 'mgs1' },
        game_type: { type: 'Main Game' },
        platforms: [
          { id: 7, name: ' PlayStation ' },
          { id: 7, name: 'PlayStation' },
          { id: 6, name: 'PC (Microsoft Windows)' },
          { name: 'Unknown id' },
          { id: 9, name: ' ' },
        ],
      },
      {
        id: 9001,
        name: 'Metal Gear Solid: The Twin Snakes',
        first_release_date: 1078185600,
        game_type: { type: 'Remake' },
        parent_game: 375,
      },
      { id: 9999, name: 'Unannounced Metal Gear', game_status: { status: ' Cancelled ' } },
      { id: 375, name: 'Metal Gear Solid' },
      { id: 1, name: '  ' },
    ],
  });

  const response = await handleRequest(
    new Request('https://worker.example/v1/series/12'),
    env,
    stub
  );

  assert.equal(response.status, 200);
  assert.equal(calls.collectionBodies[0], 'fields id,name; where id = 12; limit 1;');
  assert.equal(calls.gameBodies[0].includes('where collections = (12);'), true);
  assert.equal(calls.gameBodies[0].includes('version_parent'), true);
  assert.equal(calls.gameBodies[0].includes('limit 500;'), true);

  const payload = await response.json();
  assert.equal(payload.item.igdbCollectionId, 12);
  assert.equal(payload.item.name, 'Metal Gear');
  assert.deepEqual(
    payload.item.games.map((game) => game.igdbGameId),
    ['375', '380', '9001', '9999']
  );
  assert.deepEqual(payload.item.games[0], {
    igdbGameId: '375',
    title: 'Metal Gear Solid',
    coverUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/mgs1.jpg',
    releaseDate: '1998-09-17T00:00:00.000Z',
    releaseYear: 1998,
    gameType: 'main_game',
    parentGameIgdbId: null,
    versionParentIgdbId: null,
    platforms: [
      { id: 7, name: 'PlayStation' },
      { id: 6, name: 'PC (Microsoft Windows)' },
      { id: null, name: 'Unknown id' },
    ],
    releaseStatus: null,
  });
  assert.equal(calls.gameBodies[0].includes('platforms.id,platforms.name'), true);
  assert.equal(calls.gameBodies[0].includes('game_status.status'), true);
  assert.equal(payload.item.games[3].releaseStatus, 'cancelled');
  assert.deepEqual(payload.item.games[2].platforms, []);
  assert.equal(payload.item.games[2].gameType, 'remake');
  assert.equal(payload.item.games[2].parentGameIgdbId, '375');
  assert.equal(payload.item.games[3].releaseDate, null);
});

test('returns 404 when the series endpoint has no matching IGDB series', async () => {
  resetCaches();

  const { stub, calls } = createSeriesFetchStub({ collectionsBody: [] });

  const response = await handleRequest(
    new Request('https://worker.example/v1/series/424242'),
    env,
    stub
  );

  assert.equal(response.status, 404);
  assert.equal((await response.json()).error, 'Series not found.');
  assert.equal(calls.gameBodies.length, 0);
});

test('returns 502 when the series games request fails', async () => {
  resetCaches();

  const { stub } = createSeriesFetchStub({
    collectionsBody: [{ id: 12, name: 'Metal Gear' }],
    gamesStatus: 500,
  });

  const response = await handleRequest(
    new Request('https://worker.example/v1/series/12'),
    env,
    stub
  );

  assert.equal(response.status, 502);
});

test('series endpoint rejects ids that are not positive integers', async () => {
  resetCaches();

  const { stub } = createSeriesFetchStub({});

  for (const path of ['/v1/series/0', '/v1/series/abc', '/v1/series/12/games']) {
    const response = await handleRequest(new Request(`https://worker.example${path}`), env, stub);
    assert.equal(response.status, 404, path);
  }
});

test('normalizeIgdbSeries keeps a game whose IGDB release date is out of range, undated', () => {
  const series = normalizeIgdbSeries({ id: 12, name: 'Metal Gear' }, [
    { id: 375, name: 'Metal Gear Solid', first_release_date: 905990400 },
    { id: 376, name: 'Broken Date', first_release_date: 1e16 },
  ]);

  assert.deepEqual(
    series.games.map((game) => [game.igdbGameId, game.releaseDate, game.releaseYear]),
    [
      ['375', '1998-09-17T00:00:00.000Z', 1998],
      ['376', null, null],
    ]
  );
});

test('normalizeIgdbSeries keeps IGDB release status, normalized', () => {
  const series = normalizeIgdbSeries({ id: 12, name: 'Metal Gear' }, [
    { id: 1, name: 'Rumored', game_status: { status: 'Rumored' } },
    { id: 2, name: 'Early', game_status: { status: 'Early Access' } },
    { id: 3, name: 'Plain label', game_status: 'Delisted' },
    { id: 4, name: 'Blank', game_status: { status: '  ' } },
    { id: 5, name: 'Id only', game_status: 6 },
  ]);

  assert.deepEqual(
    series.games.map((game) => game.releaseStatus),
    ['rumored', 'early_access', 'delisted', null, null]
  );
});

test('series search returns matching series with game counts', async () => {
  resetCaches();

  const { stub, calls } = createSeriesFetchStub({
    collectionsBody: [
      { id: 12, name: ' Metal Gear ', games: [375, 380, 385] },
      { id: 340, name: 'Metal Gear Solid' },
      { id: 0, name: 'Bad' },
    ],
  });

  const response = await handleRequest(
    new Request('https://worker.example/v1/series?q=metal%20%22gear'),
    env,
    stub
  );

  assert.equal(response.status, 200);
  assert.equal(
    calls.collectionBodies[0],
    'fields id,name,games; where name ~ *"metal \\"gear"*; limit 200;'
  );
  assert.deepEqual((await response.json()).items, [
    { igdbCollectionId: 12, name: 'Metal Gear', gameCount: 3 },
    { igdbCollectionId: 340, name: 'Metal Gear Solid', gameCount: 0 },
  ]);
});

test('rankSeriesSearchResults puts exact, then word matches first, bigger series first', () => {
  const ranked = rankSeriesSearchResults(
    [
      { igdbCollectionId: 1, name: 'Dr. Mario', gameCount: 8 },
      { igdbCollectionId: 2, name: 'Mario & Luigi', gameCount: 9 },
      { igdbCollectionId: 3, name: 'Super Mario', gameCount: 123 },
      { igdbCollectionId: 4, name: 'Mario', gameCount: 2 },
      { igdbCollectionId: 5, name: 'Mario Kart', gameCount: 20 },
      { igdbCollectionId: 6, name: 'Supermarioland', gameCount: 50 },
      { igdbCollectionId: 7, name: 'A (Mario.*) tribute', gameCount: 1 },
    ],
    ' Mario '
  );

  assert.deepEqual(
    ranked.map((summary) => summary.name),
    [
      'Mario',
      'Super Mario',
      'Mario Kart',
      'Mario & Luigi',
      'Dr. Mario',
      'A (Mario.*) tribute',
      'Supermarioland',
    ]
  );

  // Multi-word queries match at a word boundary, and regex characters in the query are literal.
  assert.deepEqual(
    rankSeriesSearchResults(
      [
        { igdbCollectionId: 1, name: 'Ultimetal Gear', gameCount: 99 },
        { igdbCollectionId: 2, name: 'The Metal Gear Saga', gameCount: 1 },
      ],
      'metal gear'
    ).map((summary) => summary.igdbCollectionId),
    [2, 1]
  );
  assert.equal(
    rankSeriesSearchResults([{ igdbCollectionId: 1, name: 'x', gameCount: 0 }], '(').length,
    1
  );
  assert.equal(
    rankSeriesSearchResults(
      Array.from({ length: 40 }, (_, index) => ({
        igdbCollectionId: index + 1,
        name: `Mario ${String(index)}`,
        gameCount: index,
      })),
      'mario'
    ).length,
    30
  );
});

test('series lookup by ids dedupes and validates ids', async () => {
  resetCaches();

  const { stub, calls } = createSeriesFetchStub({
    collectionsBody: [{ id: 12, name: 'Metal Gear', games: [1] }],
  });

  const response = await handleRequest(
    new Request('https://worker.example/v1/series?ids=12,abc,12,%20340%20,0'),
    env,
    stub
  );

  assert.equal(response.status, 200);
  assert.equal(calls.collectionBodies[0], 'fields id,name,games; where id = (12,340); limit 2;');
  assert.deepEqual((await response.json()).items, [
    { igdbCollectionId: 12, name: 'Metal Gear', gameCount: 1 },
  ]);
});

test('series list endpoint skips IGDB for empty lookups and rejects short searches', async () => {
  resetCaches();

  const { stub, calls } = createSeriesFetchStub({});

  const empty = await handleRequest(
    new Request('https://worker.example/v1/series?ids=x'),
    env,
    stub
  );
  assert.equal(empty.status, 200);
  assert.deepEqual((await empty.json()).items, []);

  const short = await handleRequest(new Request('https://worker.example/v1/series?q=m'), env, stub);
  assert.equal(short.status, 400);

  const missing = await handleRequest(new Request('https://worker.example/v1/series'), env, stub);
  assert.equal(missing.status, 400);
  assert.equal(calls.collectionBodies.length, 0);
});

test('normalizeIgdbSeries returns null without a usable id and name', () => {
  assert.equal(normalizeIgdbSeries({ id: 0, name: 'Zero' }, []), null);
  assert.equal(normalizeIgdbSeries({ id: 5, name: ' ' }, []), null);
  assert.deepEqual(normalizeIgdbSeries({ id: 5, name: 'Empty' }, null), {
    igdbCollectionId: 5,
    name: 'Empty',
    games: [],
  });
});

test('returns 2D box art candidates for box art search endpoint', async () => {
  resetCaches();

  const { stub, calls } = createFetchStub({
    theGamesDbBody: {
      data: {
        games: [
          { id: 7001, game_title: 'Super Mario Odyssey' },
          { id: 7002, game_title: 'Mario Party' },
        ],
      },
      include: {
        boxart: {
          base_url: {
            original: 'https://cdn.thegamesdb.net/images/original',
            large: 'https://cdn.thegamesdb.net/images/large',
          },
          data: {
            7001: [
              { type: 'boxart', side: 'front', filename: '/box/front/odyssey.jpg' },
              { type: 'boxart', side: 'back', filename: '/box/back/odyssey.jpg' },
            ],
            7002: [{ type: 'boxart', side: 'front', filename: '/box/front/mario-party.jpg' }],
          },
        },
      },
    },
  });

  const response = await handleRequest(
    new Request(
      'https://worker.example/v1/images/boxart/search?q=super%20mario&platform=nintendo%20switch&platformIgdbId=130'
    ),
    env,
    stub
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(Array.isArray(payload.items), true);
  assert.equal(payload.items.length > 0, true);
  assert.equal(payload.items[0], 'https://cdn.thegamesdb.net/images/large/box/front/odyssey.jpg');
  assert.equal(calls.theGamesDbUrls[0].includes('filter%5Bplatform%5D=4971'), true);
  assert.equal(calls.token, 0);
  assert.equal(calls.igdb, 0);
  assert.equal(calls.theGamesDb, 1);
});

test('falls back to accent-folded TheGamesDB query when the original query returns no candidates', async () => {
  resetCaches();

  const theGamesDbUrls = [];
  const fetchStub = async (url) => {
    const normalizedUrl = String(url);

    if (normalizedUrl.startsWith('https://api.thegamesdb.net/v1.1/Games/ByGameName')) {
      theGamesDbUrls.push(normalizedUrl);

      const parsed = new URL(normalizedUrl);
      const name = parsed.searchParams.get('name');
      const isFoldedQuery = name === 'Einhander';

      const body = isFoldedQuery
        ? {
            data: {
              games: [{ id: 8001, game_title: 'Einhänder' }],
            },
            include: {
              boxart: {
                base_url: {
                  large: 'https://cdn.thegamesdb.net/images/large',
                },
                data: {
                  8001: [{ type: 'boxart', side: 'front', filename: '/box/front/einhander.jpg' }],
                },
              },
            },
          }
        : { data: { games: [] }, include: { boxart: { data: {} } } };

      return new Response(JSON.stringify(body), { status: 200 });
    }

    throw new Error(`Unexpected URL: ${url}`);
  };

  const response = await handleRequest(
    new Request('https://worker.example/v1/images/boxart/search?q=Einh%C3%A4nder'),
    env,
    fetchStub
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.deepEqual(payload.items, [
    'https://cdn.thegamesdb.net/images/large/box/front/einhander.jpg',
  ]);
  assert.equal(
    theGamesDbUrls.some((url) => url.includes('name=Einh%C3%A4nder')),
    true
  );
  assert.equal(
    theGamesDbUrls.some((url) => url.includes('name=Einhander')),
    true
  );
});

test('prioritizes TheGamesDB country_id 50 first and country_id 0 second for matching titles', async () => {
  resetCaches();

  const { stub } = createFetchStub({
    theGamesDbBody: {
      data: {
        games: [
          { id: 7101, game_title: 'SwordQuest EarthWorld', country_id: 999 },
          { id: 7102, game_title: 'SwordQuest EarthWorld', country_id: 0 },
          { id: 7103, game_title: 'SwordQuest EarthWorld', country_id: 50 },
        ],
      },
      include: {
        boxart: {
          base_url: {
            large: 'https://cdn.thegamesdb.net/images/large',
          },
          data: {
            7101: [{ type: 'boxart', side: 'front', filename: '/box/front/swordquest-other.jpg' }],
            7102: [{ type: 'boxart', side: 'front', filename: '/box/front/swordquest-zero.jpg' }],
            7103: [{ type: 'boxart', side: 'front', filename: '/box/front/swordquest-50.jpg' }],
          },
        },
      },
    },
  });

  const response = await handleRequest(
    new Request('https://worker.example/v1/images/boxart/search?q=swordquest%20earthworld'),
    env,
    stub
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.deepEqual(payload.items.slice(0, 3), [
    'https://cdn.thegamesdb.net/images/large/box/front/swordquest-50.jpg',
    'https://cdn.thegamesdb.net/images/large/box/front/swordquest-zero.jpg',
    'https://cdn.thegamesdb.net/images/large/box/front/swordquest-other.jpg',
  ]);
});

test('applies TheGamesDB region preferences after country preference', async () => {
  resetCaches();

  const { stub } = createFetchStub({
    theGamesDbBody: {
      data: {
        games: [
          { id: 7201, game_title: 'Ninja Gaiden', region_id: 0, country_id: 50 },
          { id: 7202, game_title: 'Ninja Gaiden', region_id: 1, country_id: 999 },
          { id: 7203, game_title: 'Ninja Gaiden', region_id: 2, country_id: 999 },
        ],
      },
      include: {
        boxart: {
          base_url: {
            large: 'https://cdn.thegamesdb.net/images/large',
          },
          data: {
            7201: [{ type: 'boxart', side: 'front', filename: '/box/front/ninja-country50.jpg' }],
            7202: [{ type: 'boxart', side: 'front', filename: '/box/front/ninja-region1.jpg' }],
            7203: [{ type: 'boxart', side: 'front', filename: '/box/front/ninja-region2.jpg' }],
          },
        },
      },
    },
  });

  const response = await handleRequest(
    new Request('https://worker.example/v1/images/boxart/search?q=ninja%20gaiden'),
    env,
    stub
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.deepEqual(payload.items.slice(0, 3), [
    'https://cdn.thegamesdb.net/images/large/box/front/ninja-country50.jpg',
    'https://cdn.thegamesdb.net/images/large/box/front/ninja-region2.jpg',
    'https://cdn.thegamesdb.net/images/large/box/front/ninja-region1.jpg',
  ]);
});

test('returns 400 for short box art query', async () => {
  resetCaches();

  const response = await handleRequest(
    new Request('https://worker.example/v1/images/boxart/search?q=m'),
    env,
    async () => new Response('{}', { status: 200 })
  );

  assert.equal(response.status, 400);
});

test('returns empty box art results instead of 502 when TheGamesDB fails', async () => {
  resetCaches();

  const { stub, calls } = createFetchStub({
    theGamesDbStatus: 500,
    theGamesDbBody: { error: 'thegamesdb_failed' },
  });

  const response = await handleRequest(
    new Request('https://worker.example/v1/images/boxart/search?q=metroid'),
    env,
    stub
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.deepEqual(payload, { items: [] });
  assert.equal(calls.theGamesDb, 1);
});

test('rejects non-GET requests and unknown routes', async () => {
  resetCaches();

  const postResponse = await handleRequest(
    new Request('https://worker.example/v1/games/search?q=halo', { method: 'POST' }),
    env,
    async () => new Response('{}', { status: 200 })
  );
  assert.equal(postResponse.status, 405);

  const unknownRoute = await handleRequest(
    new Request('https://worker.example/v1/unknown/path', { method: 'GET' }),
    env,
    async () => new Response('{}', { status: 200 })
  );
  assert.equal(unknownRoute.status, 404);
});

test('returns 400 for invalid game id route and maps token fetch failures to 502', async () => {
  resetCaches();

  const badGameIdRoute = await handleRequest(
    new Request('https://worker.example/v1/games/not-a-number'),
    env,
    async () => new Response('{}', { status: 200 })
  );
  assert.equal(badGameIdRoute.status, 404);

  const { stub } = createFetchStub({
    tokenStatus: 500,
  });
  const tokenFailure = await handleRequest(
    new Request('https://worker.example/v1/games/search?q=metroid'),
    env,
    stub
  );
  assert.equal(tokenFailure.status, 502);
});

test('returns empty box art results when THEGAMESDB key is missing', async () => {
  resetCaches();

  const response = await handleRequest(
    new Request('https://worker.example/v1/images/boxart/search?q=metroid'),
    {
      TWITCH_CLIENT_ID: env.TWITCH_CLIENT_ID,
      TWITCH_CLIENT_SECRET: env.TWITCH_CLIENT_SECRET,
      THEGAMESDB_API_KEY: '',
    },
    async () => new Response('{}', { status: 200 })
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.deepEqual(payload, { items: [] });
});

test('supports DEBUG_HTTP_LOGS and sanitizes sensitive token endpoint query params', async () => {
  resetCaches();
  const logs = [];
  const originalInfo = console.info;
  console.info = (...args) => {
    logs.push(args);
  };

  try {
    const fetchStub = async (url) => {
      const normalizedUrl = String(url);
      if (normalizedUrl.startsWith('https://id.twitch.tv/oauth2/token')) {
        return new Response(JSON.stringify({ access_token: 'abc123', expires_in: 3600 }), {
          status: 200,
        });
      }
      if (normalizedUrl === 'https://api.igdb.com/v4/games') {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const response = await handleRequest(
      new Request('https://worker.example/v1/games/search?q=metroid'),
      {
        ...env,
        DEBUG_HTTP_LOGS: 'true',
      },
      fetchStub
    );

    assert.equal(response.status, 200);
    assert.equal(logs.length > 0, true);
  } finally {
    console.info = originalInfo;
  }
});

test('returns 429 for local burst rate limiting', async () => {
  resetCaches();
  const { stub } = createFetchStub({ igdbBody: [] });
  const now = () => Date.UTC(2026, 0, 1, 0, 0, 0);
  let lastResponse = null;

  for (let index = 0; index < 61; index += 1) {
    lastResponse = await handleRequest(
      new Request('https://worker.example/v1/games/search?q=zelda', {
        headers: { 'x-forwarded-for': '192.0.2.1' },
      }),
      env,
      stub,
      { now }
    );
  }

  assert.equal(lastResponse.status, 429);
  assert.ok(Number(lastResponse.headers.get('Retry-After') ?? '0') >= 20);
});

test('returns 429 when IGDB platforms endpoint is rate limited', async () => {
  resetCaches();

  const { stub } = createFetchStub({
    igdbPlatformsStatus: 429,
  });

  const response = await handleRequest(
    new Request('https://worker.example/v1/platforms'),
    env,
    stub
  );
  assert.equal(response.status, 429);
  assert.ok(Number(response.headers.get('Retry-After') ?? '0') >= 20);
});

test('limits IGDB metadata proxy concurrency to eight open upstream requests', async () => {
  resetCaches();

  let activeIgdbRequests = 0;
  let maxActiveIgdbRequests = 0;
  let releaseIgdbRequests;
  let resolveEightStarted;
  const igdbReleasePromise = new Promise((resolve) => {
    releaseIgdbRequests = resolve;
  });
  const eightStartedPromise = new Promise((resolve) => {
    resolveEightStarted = resolve;
  });

  const fetchStub = async (url) => {
    const normalizedUrl = String(url);

    if (normalizedUrl.startsWith('https://id.twitch.tv/oauth2/token')) {
      return new Response(JSON.stringify({ access_token: 'abc123', expires_in: 3600 }), {
        status: 200,
      });
    }

    if (normalizedUrl === 'https://api.igdb.com/v4/games') {
      activeIgdbRequests += 1;
      maxActiveIgdbRequests = Math.max(maxActiveIgdbRequests, activeIgdbRequests);
      if (activeIgdbRequests === 8) {
        resolveEightStarted();
      }
      await igdbReleasePromise;
      activeIgdbRequests -= 1;

      return new Response(JSON.stringify([]), { status: 200 });
    }

    throw new Error(`Unexpected URL: ${url}`);
  };

  const requests = Array.from({ length: 9 }, () =>
    handleRequest(
      new Request('https://worker.example/v1/games/search?q=halo'),
      {
        ...env,
        RATE_LIMIT_OUTBOUND_IGDB_METADATA_PROXY_REQUESTS_PER_SECOND: '1000',
        RATE_LIMIT_OUTBOUND_IGDB_METADATA_PROXY_MAX_CONCURRENT: '8',
      },
      fetchStub
    )
  );

  await eightStartedPromise;

  assert.equal(maxActiveIgdbRequests, 8);
  assert.equal(activeIgdbRequests, 8);

  releaseIgdbRequests();
  const responses = await Promise.all(requests);

  assert.equal(maxActiveIgdbRequests, 8);
  assert.equal(
    responses.every((response) => response.status === 200),
    true
  );
});

test('returns 502 when Twitch credentials are missing for IGDB routes', async () => {
  resetCaches();

  const response = await handleRequest(
    new Request('https://worker.example/v1/games/search?q=zelda'),
    {
      ...env,
      TWITCH_CLIENT_ID: '',
      TWITCH_CLIENT_SECRET: '',
    },
    async () => new Response('{}', { status: 200 })
  );

  assert.equal(response.status, 502);
});

test('testable helpers normalize query/id/url utilities', () => {
  const url = new URL('https://worker.example/test?platformIgdbId=130');
  const invalidUrl = new URL('https://worker.example/test?platformIgdbId=abc');

  assert.equal(__testables.normalizePlatformIgdbIdQuery(url), 130);
  assert.equal(__testables.normalizePlatformIgdbIdQuery(invalidUrl), null);
  assert.equal(__testables.resolveTheGamesDbPlatformId(130), 4971);
  assert.equal(__testables.resolveTheGamesDbPlatformId(-1), null);

  const sanitized = __testables.sanitizeUrlForLogs(
    'https://id.twitch.tv/oauth2/token?client_id=abc&client_secret=xyz'
  );
  assert.equal(sanitized.includes('client_secret=***'), true);
  assert.equal(__testables.buildBodyPreview('abc'), 'abc');
  assert.equal(__testables.buildBodyPreview(''), undefined);
});

test('testable helpers parse limit/offset and retry-after variants', () => {
  const rangeUrl = new URL('https://worker.example/x?limit=250&offset=-5');
  const fallbackUrl = new URL('https://worker.example/x?limit=zzz&offset=bad');

  assert.equal(__testables.normalizeLimitQuery(rangeUrl, 20), 100);
  assert.equal(__testables.normalizeLimitQuery(fallbackUrl, 20), 20);
  assert.equal(__testables.normalizeOffsetQuery(rangeUrl), 0);
  assert.equal(__testables.normalizeOffsetQuery(fallbackUrl), 0);

  assert.equal(__testables.parseRetryAfterSeconds('30', Date.UTC(2026, 0, 1, 0, 0, 0)), 30);
  assert.equal(__testables.parseRetryAfterSeconds('0', Date.UTC(2026, 0, 1, 0, 0, 0)), 20);
  assert.equal(
    __testables.resolveRetryAfterSecondsFromHeaders(
      new Headers({ 'Retry-After': 'Thu, 01 Jan 2026 00:00:40 GMT' }),
      Date.UTC(2026, 0, 1, 0, 0, 0)
    ) >= 20,
    true
  );
});

test('testable helpers normalize optional values and TheGamesDB url composition', () => {
  assert.equal(__testables.normalizeOptionalText('  test  '), 'test');
  assert.equal(__testables.normalizeOptionalText('   '), null);
  assert.equal(__testables.normalizeNumericValue(1.5), 1.5);
  assert.equal(__testables.normalizeNumericValue('2.75'), 2.75);
  assert.equal(__testables.normalizeNumericValue('bad'), null);

  assert.deepEqual(__testables.normalizeIgdbNamedCollection([{ name: 'A' }, { name: 'A' }]), ['A']);
  assert.deepEqual(__testables.normalizeIgdbReferenceIds([{ id: 1 }, 2, 'bad']), ['1', '2']);
  assert.deepEqual(
    __testables.normalizeIgdbCompanyNames(
      {
        involved_companies: [
          { developer: true, company: { name: 'Nintendo' } },
          { developer: false, company: { name: 'Capcom' } },
        ],
      },
      'developer'
    ),
    ['Nintendo']
  );

  assert.equal(
    __testables.normalizeTheGamesDbUrl('/box/front.jpg', 'https://cdn.thegamesdb.net/images/large'),
    'https://cdn.thegamesdb.net/images/large/box/front.jpg'
  );
  assert.equal(
    __testables.normalizeTheGamesDbUrl('https://example.com/x.jpg', ''),
    'https://example.com/x.jpg'
  );
  assert.equal(
    __testables.normalizeTheGamesDbUrl('', 'https://cdn.thegamesdb.net/images/large'),
    null
  );
});

test('testable helpers support accent folding and unique query fallbacks', () => {
  assert.equal(__testables.foldToAsciiForSearch('Einhänder'), 'Einhander');
  assert.equal(__testables.foldToAsciiForSearch(''), '');
  assert.deepEqual(__testables.buildQueryFallbacks('Einhänder'), ['Einhänder', 'Einhander']);
  assert.deepEqual(__testables.buildQueryFallbacks('Metroid'), ['Metroid']);
});

test('testable helpers cover IGDB remaster/remake ranking and original references', () => {
  assert.equal(__testables.normalizeIgdbReferenceId(42), '42');
  assert.equal(__testables.normalizeIgdbReferenceId({ id: 7 }), '7');
  assert.equal(__testables.normalizeIgdbReferenceId('bad'), null);

  assert.equal(__testables.normalizeIgdbRankScore({ rating_count: 10 }), 10);
  assert.equal(__testables.normalizeIgdbRankScore({}), Number.NEGATIVE_INFINITY);
  assert.equal(__testables.normalizeGameTypeLabel(' Remake '), 'remake');
  assert.equal(__testables.normalizeGameTypeLabel({ type: ' Remaster ' }), 'remaster');
  assert.equal(__testables.normalizeGameTypeValue('Action RPG'), 'action_rpg');
  assert.equal(__testables.isRemakeOrRemaster('remaster', null), true);
  assert.equal(__testables.isRemakeOrRemaster(null, 8), true);
  assert.equal(__testables.getOriginalGameId({ parent_game: 99 }), '99');
  assert.equal(__testables.getOriginalGameId({ version_parent: { id: 101 } }), '101');

  const ranked = __testables.sortIgdbSearchResults([
    { id: 2, name: 'Game B', total_rating_count: 5, game_type: { type: 'remake' }, parent_game: 1 },
    { id: 1, name: 'Game A', total_rating_count: 10 },
  ]);
  assert.equal(ranked[0].id, 1);
  assert.equal(ranked[1].id, 2);
});

test('testable helpers cover timeouts, escaping, and box art candidate ranking utilities', () => {
  assert.equal(
    __testables.getIgdbRequestTimeoutMs({
      RATE_LIMIT_OUTBOUND_IGDB_METADATA_PROXY_REQUEST_TIMEOUT_MS: '500',
    }),
    15000
  );
  assert.equal(
    __testables.getIgdbRequestTimeoutMs({
      RATE_LIMIT_OUTBOUND_IGDB_METADATA_PROXY_REQUEST_TIMEOUT_MS: '150000',
    }),
    120000
  );
  assert.equal(
    __testables.getTheGamesDbRequestTimeoutMs({ THEGAMESDB_REQUEST_TIMEOUT_MS: '2000' }),
    2000
  );
  assert.equal(__testables.escapeQuery('Metal; Gear \"Solid\"\n'), 'Metal Gear \\"Solid\\"');

  assert.equal(__testables.getTitleSimilarityScore('Chrono Trigger', 'Chrono Trigger') > 100, true);
  assert.equal(__testables.getTitleSimilarityScore('', 'Chrono Trigger'), -1);
  assert.equal(__testables.getTheGamesDbRegionPreferenceScoreFromIds({ countryId: 50 }), 40);
  assert.equal(__testables.getTheGamesDbRegionPreferenceScoreFromIds({ countryId: 0 }), 30);
  assert.equal(__testables.getTheGamesDbRegionPreferenceScoreFromIds({ regionId: 2 }), 20);
  assert.equal(__testables.getTheGamesDbRegionPreferenceScoreFromIds({ regionId: 1 }), 10);
  assert.equal(__testables.getTheGamesDbRegionId({ region_id: 2 }), 2);
  assert.equal(__testables.getTheGamesDbCountryId({ country_id: 50 }), 50);

  const candidates = __testables.findTheGamesDbBoxArtCandidates(
    {
      data: { games: [{ id: 1, game_title: 'Chrono Trigger', country_id: 50, platform: 'SNES' }] },
      include: {
        boxart: {
          base_url: { large: 'https://cdn.thegamesdb.net/images/large' },
          data: {
            1: [
              { type: 'boxart', side: 'front', filename: '/front.jpg' },
              { type: 'boxart', side: 'back', filename: '/back.jpg' },
            ],
          },
        },
      },
    },
    'Chrono Trigger',
    'SNES'
  );
  assert.equal(candidates.length > 0, true);
});
