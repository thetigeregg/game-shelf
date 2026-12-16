import assert from 'node:assert/strict';
import test from 'node:test';
import fastifyFactory, { FastifyInstance } from 'fastify';
import { registerSyncRoutes } from './sync.js';

function toPrimitiveString(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }

  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }

  return '';
}

class FakeSyncClient {
  private latestEventId = 0;
  private readonly games = new Map<string, Record<string, unknown>>();

  seedGame(
    payload: Record<string, unknown> & { igdbGameId: string; platformIgdbId: number }
  ): void {
    this.games.set(this.gameKey(payload.igdbGameId, payload.platformIgdbId), payload);
  }

  query(sql: string, params: unknown[] = []): Promise<{ rows: unknown[] }> {
    const normalized = sql.replace(/\s+/g, ' ').trim().toLowerCase();

    if (normalized.startsWith('select result from idempotency_keys')) {
      return Promise.resolve({ rows: [] });
    }

    if (
      normalized.startsWith(
        'select payload from games where igdb_game_id = $1 and platform_igdb_id = $2 limit 1'
      )
    ) {
      const igdbGameId = toPrimitiveString(params[0]);
      const platformIgdbId = Number(params[1] ?? 0);
      const payload = this.games.get(this.gameKey(igdbGameId, platformIgdbId));
      return Promise.resolve({ rows: payload ? [{ payload }] : [] });
    }

    if (normalized.startsWith('insert into games')) {
      const payload = parsePayload(params[2]);
      this.games.set(this.gameKey(toPrimitiveString(params[0]), Number(params[1] ?? 0)), payload);
      return Promise.resolve({ rows: [{ payload }] });
    }

    if (normalized.startsWith('insert into sync_events')) {
      this.latestEventId += 1;
      return Promise.resolve({ rows: [] });
    }

    if (normalized.startsWith('insert into idempotency_keys')) {
      return Promise.resolve({ rows: [] });
    }

    if (normalized.startsWith('select coalesce(max(event_id), 0) as event_id from sync_events')) {
      return Promise.resolve({ rows: [{ event_id: this.latestEventId }] });
    }

    if (normalized === 'begin' || normalized === 'commit' || normalized === 'rollback') {
      return Promise.resolve({ rows: [] });
    }

    throw new Error(`Unexpected SQL: ${sql}`);
  }

  release(): void {
    // No-op for test client.
  }

  private gameKey(igdbGameId: string, platformIgdbId: number): string {
    return `${igdbGameId}::${String(platformIgdbId)}`;
  }
}

class FakePool {
  private readonly client = new FakeSyncClient();

  connect(): Promise<FakeSyncClient> {
    return Promise.resolve(this.client);
  }

  query(): Promise<{ rows: unknown[] }> {
    return Promise.resolve({ rows: [] });
  }
}

async function createSyncApp(): Promise<FastifyInstance> {
  const app = fastifyFactory({ logger: false });
  await registerSyncRoutes(app, new FakePool() as never);
  return app;
}

void test('sync push normalizes game notes line endings', async () => {
  const app = await createSyncApp();

  const response = await app.inject({
    method: 'POST',
    url: '/v1/sync/push',
    payload: {
      operations: [
        {
          opId: 'op-1',
          entityType: 'game',
          operation: 'upsert',
          payload: {
            igdbGameId: '123',
            platformIgdbId: 130,
            title: 'Game',
            platform: 'Switch',
            listType: 'collection',
            notes: 'Line 1\r\nLine 2',
          },
          clientTimestamp: '2026-01-01T00:00:00.000Z',
        },
      ],
    },
  });

  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body) as {
    results: Array<{ normalizedPayload?: { notes?: string } }>;
  };
  assert.equal(body.results[0]?.normalizedPayload?.notes, 'Line 1\nLine 2');

  await app.close();
});

void test('sync push normalizes HLTB and review fetch dates in game payload', async () => {
  const app = await createSyncApp();

  const response = await app.inject({
    method: 'POST',
    url: '/v1/sync/push',
    payload: {
      operations: [
        {
          opId: 'op-fetched-at-normalize-1',
          entityType: 'game',
          operation: 'upsert',
          payload: {
            igdbGameId: '125',
            platformIgdbId: 6,
            title: 'Game',
            platform: 'PC (Microsoft Windows)',
            listType: 'collection',
            hltbFetchedAt: ' 2026-11-01T10:00:00.000Z ',
            reviewFetchedAt: '   ',
          },
          clientTimestamp: '2026-01-01T00:00:00.000Z',
        },
      ],
    },
  });

  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body) as {
    results: Array<{ normalizedPayload?: Record<string, unknown> }>;
  };
  const normalizedPayload = body.results[0]?.normalizedPayload ?? {};
  assert.equal(normalizedPayload['hltbFetchedAt'], '2026-11-01T10:00:00.000Z');
  assert.equal(normalizedPayload['reviewFetchedAt'], null);

  await app.close();
});

void test('sync push keeps a stored fetch date while its values are unchanged, clears it when they change', async () => {
  const app = await createSyncApp();
  const push = async (opId: string, fields: Record<string, unknown>) => {
    const response = await app.inject({
      method: 'POST',
      url: '/v1/sync/push',
      payload: {
        operations: [
          {
            opId,
            entityType: 'game',
            operation: 'upsert',
            payload: {
              igdbGameId: '126',
              platformIgdbId: 6,
              title: 'Game',
              platform: 'PC (Microsoft Windows)',
              listType: 'collection',
              ...fields,
            },
            clientTimestamp: '2026-01-01T00:00:00.000Z',
          },
        ],
      },
    });
    const body = JSON.parse(response.body) as {
      results: Array<{ normalizedPayload?: Record<string, unknown> }>;
    };
    return body.results[0]?.normalizedPayload ?? {};
  };

  await push('op-fetched-at-1', {
    hltbMainHours: 12,
    hltbFetchedAt: '2026-11-01T10:00:00.000Z',
    reviewScore: 85,
    reviewSource: 'metacritic',
    reviewFetchedAt: '2026-10-30T08:00:00.000Z',
  });

  // A client that hasn't pulled the dates yet pushes null with the same values: dates stay.
  const stale = await push('op-fetched-at-2', {
    hltbMainHours: 12,
    hltbFetchedAt: null,
    reviewScore: 85,
    reviewSource: 'metacritic',
    reviewFetchedAt: null,
    notes: 'edited on the phone',
  });
  assert.equal(stale['hltbFetchedAt'], '2026-11-01T10:00:00.000Z');
  assert.equal(stale['reviewFetchedAt'], '2026-10-30T08:00:00.000Z');

  // New HLTB hours without a date (e.g. a CSV import): the old date no longer applies.
  const imported = await push('op-fetched-at-3', {
    hltbMainHours: 20,
    hltbFetchedAt: null,
    reviewScore: 85,
    reviewSource: 'metacritic',
  });
  assert.equal(imported['hltbFetchedAt'], null);
  assert.equal(imported['reviewFetchedAt'], '2026-10-30T08:00:00.000Z');

  await app.close();
});

void test('sync push normalizes unified pricing fields in game payload', async () => {
  const app = await createSyncApp();

  const response = await app.inject({
    method: 'POST',
    url: '/v1/sync/push',
    payload: {
      operations: [
        {
          opId: 'op-pricing-normalize-1',
          entityType: 'game',
          operation: 'upsert',
          payload: {
            igdbGameId: '124',
            // A platform whose prices the server doesn't own, so the client's fields are kept.
            platformIgdbId: 6,
            title: 'Game',
            platform: 'PC (Microsoft Windows)',
            listType: 'wishlist',
            priceSource: 'steam_store',
            priceFetchedAt: '   ',
            priceAmount: '19.995',
            priceCurrency: ' chf ',
            priceRegularAmount: -1,
            priceDiscountPercent: '120',
            priceIsFree: 'true',
            priceUrl: '//store.example.com/game/124',
          },
          clientTimestamp: '2026-01-01T00:00:00.000Z',
        },
      ],
    },
  });

  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body) as {
    results: Array<{ normalizedPayload?: Record<string, unknown> }>;
  };
  const normalizedPayload = body.results[0]?.normalizedPayload ?? {};
  assert.equal(normalizedPayload['priceSource'], 'steam_store');
  assert.equal(normalizedPayload['priceFetchedAt'], null);
  assert.equal(normalizedPayload['priceAmount'], 20);
  assert.equal(normalizedPayload['priceCurrency'], 'CHF');
  assert.equal(normalizedPayload['priceRegularAmount'], null);
  assert.equal(normalizedPayload['priceDiscountPercent'], null);
  assert.equal(normalizedPayload['priceIsFree'], true);
  assert.equal(normalizedPayload['priceUrl'], 'https://store.example.com/game/124');
  assert.equal(Object.prototype.hasOwnProperty.call(normalizedPayload, 'steamAppId'), false);

  await app.close();
});

async function pushGame(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const app = await createSyncApp();
  try {
    const response = await app.inject({
      method: 'POST',
      url: '/v1/sync/push',
      payload: {
        operations: [
          {
            opId: `op-${String(payload['igdbGameId'])}`,
            entityType: 'game',
            operation: 'upsert',
            payload,
            clientTimestamp: '2026-01-01T00:00:00.000Z',
          },
        ],
      },
    });
    assert.equal(response.statusCode, 200);
    const body = JSON.parse(response.body) as {
      results: Array<{ normalizedPayload?: Record<string, unknown> }>;
    };
    return body.results[0]?.normalizedPayload ?? {};
  } finally {
    await app.close();
  }
}

void test('sync push keeps server PS4/PS5 prices when a client sends a non-store price', async () => {
  // An older app version doesn't know the PlayStation Store source: it sends null or a price
  // from another source, which mustn't replace the server's store price.
  for (const priceSource of [null, 'psprices']) {
    const normalized = await pushGame({
      igdbGameId: '125',
      platformIgdbId: 167,
      title: 'Game',
      platform: 'PlayStation 5',
      listType: 'wishlist',
      priceSource,
      priceAmount: 31.9,
      priceUrl: 'https://psprices.com/region-ch/game/1/game',
      psPricesMatchLocked: true,
    });
    for (const key of ['priceSource', 'priceAmount', 'priceUrl', 'psPricesMatchLocked']) {
      assert.equal(Object.prototype.hasOwnProperty.call(normalized, key), false, key);
    }
  }
});

void test('sync push keeps server Switch prices when a client sends a non-eShop price', async () => {
  for (const platformIgdbId of [130, 508]) {
    const normalized = await pushGame({
      igdbGameId: '128',
      platformIgdbId,
      title: 'Game',
      platform: 'Switch',
      listType: 'wishlist',
      priceSource: 'psprices',
      priceAmount: 39.9,
      psPricesMatchLocked: true,
    });
    for (const key of ['priceSource', 'priceAmount', 'psPricesMatchLocked']) {
      assert.equal(Object.prototype.hasOwnProperty.call(normalized, key), false, key);
    }
  }
});

void test('sync push ignores a price whose source the server no longer knows', async () => {
  // An older app can still send a psprices price for a Steam-priced game; taking its amount with a
  // null source would leave a price without a source.
  const normalized = await pushGame({
    igdbGameId: '129',
    platformIgdbId: 6,
    title: 'Game',
    platform: 'PC',
    listType: 'wishlist',
    priceSource: 'psprices',
    priceAmount: 19.9,
    priceUrl: 'https://psprices.com/region-ch/game/1/game',
  });
  for (const key of ['priceSource', 'priceAmount', 'priceUrl']) {
    assert.equal(Object.prototype.hasOwnProperty.call(normalized, key), false, key);
  }

  const steam = await pushGame({
    igdbGameId: '130',
    platformIgdbId: 6,
    title: 'Game',
    platform: 'PC',
    listType: 'wishlist',
    priceSource: 'steam_store',
    priceAmount: 9.9,
  });
  assert.equal(steam['priceSource'], 'steam_store');
  assert.equal(steam['priceAmount'], 9.9);
});

void test('sync push keeps server store prices even when a client sends the same source', async () => {
  // A current app can push a store price it saved before going offline, older than the server's.
  for (const [platformIgdbId, priceSource] of [
    [48, 'playstation_store'],
    [130, 'nintendo_eshop'],
  ] as const) {
    const normalized = await pushGame({
      igdbGameId: '126',
      platformIgdbId,
      title: 'Game',
      platform: 'Console',
      listType: 'wishlist',
      priceSource,
      priceAmount: 49.62,
      priceFetchedAt: '2026-01-01T00:00:00.000Z',
    });
    for (const key of ['priceSource', 'priceAmount', 'priceFetchedAt']) {
      assert.equal(Object.prototype.hasOwnProperty.call(normalized, key), false, key);
    }
  }
});

void test('sync push accepts client prices for platforms the server does not price', async () => {
  const steamGame = await pushGame({
    igdbGameId: '129',
    platformIgdbId: 6,
    title: 'Game',
    platform: 'PC (Microsoft Windows)',
    listType: 'wishlist',
    priceSource: 'steam_store',
    priceAmount: 19.5,
  });
  assert.equal(steamGame['priceSource'], 'steam_store');
  assert.equal(steamGame['priceAmount'], 19.5);
});

void test('sync push only includes steamAppId when provided in payload', async () => {
  const app = await createSyncApp();

  const omittedResponse = await app.inject({
    method: 'POST',
    url: '/v1/sync/push',
    payload: {
      operations: [
        {
          opId: 'op-steam-app-omitted-1',
          entityType: 'game',
          operation: 'upsert',
          payload: {
            igdbGameId: '125',
            platformIgdbId: 130,
            title: 'Game',
            platform: 'Switch',
            listType: 'collection',
          },
          clientTimestamp: '2026-01-01T00:00:00.000Z',
        },
      ],
    },
  });

  assert.equal(omittedResponse.statusCode, 200);
  const omittedBody = JSON.parse(omittedResponse.body) as {
    results: Array<{ normalizedPayload?: Record<string, unknown> }>;
  };
  const omittedPayload = omittedBody.results[0]?.normalizedPayload ?? {};
  assert.equal(Object.prototype.hasOwnProperty.call(omittedPayload, 'steamAppId'), false);

  const explicitNullResponse = await app.inject({
    method: 'POST',
    url: '/v1/sync/push',
    payload: {
      operations: [
        {
          opId: 'op-steam-app-null-1',
          entityType: 'game',
          operation: 'upsert',
          payload: {
            igdbGameId: '126',
            platformIgdbId: 130,
            title: 'Game',
            platform: 'Switch',
            listType: 'collection',
            steamAppId: null,
          },
          clientTimestamp: '2026-01-01T00:00:00.000Z',
        },
      ],
    },
  });

  assert.equal(explicitNullResponse.statusCode, 200);
  const explicitNullBody = JSON.parse(explicitNullResponse.body) as {
    results: Array<{ normalizedPayload?: Record<string, unknown> }>;
  };
  const explicitNullPayload = explicitNullBody.results[0]?.normalizedPayload ?? {};
  assert.equal(Object.prototype.hasOwnProperty.call(explicitNullPayload, 'steamAppId'), true);
  assert.equal(explicitNullPayload['steamAppId'], null);

  await app.close();
});

void test('sync push rejects credential-bearing website urls from game payloads', async () => {
  const app = await createSyncApp();

  const response = await app.inject({
    method: 'POST',
    url: '/v1/sync/push',
    payload: {
      operations: [
        {
          opId: 'op-websites-credentials-1',
          entityType: 'game',
          operation: 'upsert',
          payload: {
            igdbGameId: '127',
            platformIgdbId: 130,
            title: 'Game',
            platform: 'Switch',
            listType: 'collection',
            websites: [
              {
                provider: 'unknown',
                providerLabel: 'Unknown Store',
                url: 'https://user:pass@example.com/store/test-game',
                typeId: 1,
                typeName: 'Official Website',
                trusted: true,
              },
              {
                provider: 'steam',
                providerLabel: 'Steam',
                url: '//store.steampowered.com/app/620/Portal_2/',
                typeId: 13,
                typeName: 'Steam',
                trusted: true,
              },
            ],
          },
          clientTimestamp: '2026-01-01T00:00:00.000Z',
        },
      ],
    },
  });

  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body) as {
    results: Array<{ normalizedPayload?: Record<string, unknown> }>;
  };
  assert.deepEqual(body.results[0]?.normalizedPayload?.['websites'], [
    {
      provider: 'steam',
      providerLabel: 'Steam',
      url: 'https://store.steampowered.com/app/620/Portal_2/',
      typeId: 13,
      typeName: 'Steam',
      trusted: true,
    },
  ]);

  await app.close();
});

void test('sync push rejects unsupported and malformed external urls from game payloads', async () => {
  const app = await createSyncApp();

  const response = await app.inject({
    method: 'POST',
    url: '/v1/sync/push',
    payload: {
      operations: [
        {
          opId: 'op-websites-invalid-1',
          entityType: 'game',
          operation: 'upsert',
          payload: {
            igdbGameId: '128',
            // Not a server-priced platform, so priceUrl is normalized rather than dropped.
            platformIgdbId: 6,
            title: 'Game',
            platform: 'PC (Microsoft Windows)',
            listType: 'collection',
            priceUrl: 'javascript:alert(1)',
            websites: [
              {
                provider: null,
                providerLabel: null,
                url: '/local/path',
                typeId: 1,
                typeName: 'Official Website',
                trusted: false,
              },
              {
                provider: null,
                providerLabel: null,
                url: 'http://[::1]:notaport',
                typeId: 1,
                typeName: 'Official Website',
                trusted: false,
              },
              {
                provider: null,
                providerLabel: null,
                url: '//user:pass@example.com/store/test-game',
                typeId: 1,
                typeName: 'Official Website',
                trusted: false,
              },
            ],
          },
          clientTimestamp: '2026-01-01T00:00:00.000Z',
        },
      ],
    },
  });

  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body) as {
    results: Array<{ normalizedPayload?: Record<string, unknown> }>;
  };
  const normalizedPayload = body.results[0]?.normalizedPayload ?? {};
  assert.equal(normalizedPayload['priceUrl'], null);
  assert.deepEqual(normalizedPayload['websites'], []);

  await app.close();
});

void test('sync push returns merged game payload from upsert result', async () => {
  class MergeAwareSyncClient extends FakeSyncClient {
    override query(sql: string, params: unknown[] = []): Promise<{ rows: unknown[] }> {
      const normalized = sql.replace(/\s+/g, ' ').trim().toLowerCase();
      if (normalized.startsWith('insert into games')) {
        const payload = parsePayload(params[2]);
        return Promise.resolve({
          rows: [
            {
              payload: {
                ...payload,
                themes: ['Action'],
                keywords: ['aliens'],
                screenshots: [{ id: 1, imageId: 'abc' }],
                videos: [{ id: 2, videoId: 'vid' }],
              },
            },
          ],
        });
      }
      return super.query(sql, params);
    }
  }

  class MergeAwarePool extends FakePool {
    override connect(): Promise<MergeAwareSyncClient> {
      return Promise.resolve(new MergeAwareSyncClient());
    }
  }

  const app = fastifyFactory({ logger: false });
  await registerSyncRoutes(app, new MergeAwarePool() as never);

  const response = await app.inject({
    method: 'POST',
    url: '/v1/sync/push',
    payload: {
      operations: [
        {
          opId: 'op-merge-1',
          entityType: 'game',
          operation: 'upsert',
          payload: {
            igdbGameId: '123',
            platformIgdbId: 130,
            title: 'Game',
            platform: 'Switch',
            listType: 'collection',
          },
          clientTimestamp: '2026-01-01T00:00:00.000Z',
        },
      ],
    },
  });

  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body) as {
    results: Array<{ normalizedPayload?: Record<string, unknown> }>;
  };
  assert.deepEqual(body.results[0]?.normalizedPayload?.['themes'], ['Action']);
  assert.deepEqual(body.results[0]?.normalizedPayload?.['keywords'], ['aliens']);

  await app.close();
});

void test('sync push preserves existing thegamesdb cover when stale replay sends mixed igdb url', async () => {
  class StaleCoverSyncClient extends FakeSyncClient {
    constructor() {
      super();
      this.seedGame({
        igdbGameId: '986',
        platformIgdbId: 11,
        title: 'Halo 2',
        platform: 'Xbox',
        listType: 'collection',
        updatedAt: '2026-03-22T12:50:00.000Z',
        coverUrl: 'https://cdn.thegamesdb.net/images/original/boxart/front/55555-1.jpg',
        coverSource: 'thegamesdb',
        customCoverUrl: null,
      });
    }
  }

  class StaleCoverPool extends FakePool {
    override connect(): Promise<StaleCoverSyncClient> {
      return Promise.resolve(new StaleCoverSyncClient());
    }
  }

  const app = fastifyFactory({ logger: false });
  await registerSyncRoutes(app, new StaleCoverPool() as never);

  const response = await app.inject({
    method: 'POST',
    url: '/v1/sync/push',
    payload: {
      operations: [
        {
          opId: 'op-cover-stale-1',
          entityType: 'game',
          operation: 'upsert',
          payload: {
            igdbGameId: '986',
            platformIgdbId: 11,
            title: 'Halo 2',
            platform: 'Xbox',
            listType: 'collection',
            updatedAt: '2026-03-14T14:37:38.764Z',
            coverUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/co1xyz.jpg',
            coverSource: 'thegamesdb',
            customCoverUrl: null,
          },
          clientTimestamp: '2026-03-22T12:51:00.000Z',
        },
      ],
    },
  });

  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body) as {
    results: Array<{ normalizedPayload?: Record<string, unknown> }>;
  };
  assert.equal(
    body.results[0]?.normalizedPayload?.['coverUrl'],
    'https://cdn.thegamesdb.net/images/original/boxart/front/55555-1.jpg'
  );
  assert.equal(body.results[0]?.normalizedPayload?.['coverSource'], 'thegamesdb');

  await app.close();
});

void test('sync push preserves existing cover pair but accepts valid custom cover during mixed-state migration', async () => {
  class MixedCoverSyncClient extends FakeSyncClient {
    constructor() {
      super();
      this.seedGame({
        igdbGameId: '987',
        platformIgdbId: 11,
        title: 'Halo 3',
        platform: 'Xbox 360',
        listType: 'collection',
        updatedAt: '2026-03-22T12:50:00.000Z',
        coverUrl: 'https://cdn.thegamesdb.net/images/original/boxart/front/55556-1.jpg',
        coverSource: 'thegamesdb',
        customCoverUrl: null,
      });
    }
  }

  class MixedCoverPool extends FakePool {
    override connect(): Promise<MixedCoverSyncClient> {
      return Promise.resolve(new MixedCoverSyncClient());
    }
  }

  const app = fastifyFactory({ logger: false });
  await registerSyncRoutes(app, new MixedCoverPool() as never);

  const response = await app.inject({
    method: 'POST',
    url: '/v1/sync/push',
    payload: {
      operations: [
        {
          opId: 'op-cover-mixed-1',
          entityType: 'game',
          operation: 'upsert',
          payload: {
            igdbGameId: '987',
            platformIgdbId: 11,
            title: 'Halo 3',
            platform: 'Xbox 360',
            listType: 'collection',
            updatedAt: '2026-03-22T12:55:00.000Z',
            coverUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/co1abc.jpg',
            coverSource: 'thegamesdb',
            customCoverUrl: ' https://images.example.com/custom-cover.jpg ',
          },
          clientTimestamp: '2026-03-22T12:56:00.000Z',
        },
      ],
    },
  });

  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body) as {
    results: Array<{ normalizedPayload?: Record<string, unknown> }>;
  };
  assert.equal(
    body.results[0]?.normalizedPayload?.['coverUrl'],
    'https://cdn.thegamesdb.net/images/original/boxart/front/55556-1.jpg'
  );
  assert.equal(body.results[0]?.normalizedPayload?.['coverSource'], 'thegamesdb');
  assert.equal(
    body.results[0]?.normalizedPayload?.['customCoverUrl'],
    'https://images.example.com/custom-cover.jpg'
  );

  await app.close();
});

void test('sync push preserves newer custom cover against stale replay clear', async () => {
  class CustomCoverSyncClient extends FakeSyncClient {
    constructor() {
      super();
      this.seedGame({
        igdbGameId: '1000',
        platformIgdbId: 130,
        title: 'Custom Cover Game',
        platform: 'Switch',
        listType: 'collection',
        updatedAt: '2026-03-22T12:00:00.000Z',
        coverUrl: 'https://cdn.thegamesdb.net/images/original/boxart/front/99999-1.jpg',
        coverSource: 'thegamesdb',
        customCoverUrl: 'data:image/png;base64,Zm9v',
      });
    }
  }

  class CustomCoverPool extends FakePool {
    override connect(): Promise<CustomCoverSyncClient> {
      return Promise.resolve(new CustomCoverSyncClient());
    }
  }

  const app = fastifyFactory({ logger: false });
  await registerSyncRoutes(app, new CustomCoverPool() as never);

  const response = await app.inject({
    method: 'POST',
    url: '/v1/sync/push',
    payload: {
      operations: [
        {
          opId: 'op-cover-custom-stale-1',
          entityType: 'game',
          operation: 'upsert',
          payload: {
            igdbGameId: '1000',
            platformIgdbId: 130,
            title: 'Custom Cover Game',
            platform: 'Switch',
            listType: 'collection',
            updatedAt: '2026-03-20T12:00:00.000Z',
            coverUrl: 'https://cdn.thegamesdb.net/images/original/boxart/front/99999-1.jpg',
            coverSource: 'thegamesdb',
            customCoverUrl: null,
          },
          clientTimestamp: '2026-03-22T12:05:00.000Z',
        },
      ],
    },
  });

  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body) as {
    results: Array<{ normalizedPayload?: Record<string, unknown> }>;
  };
  assert.equal(
    body.results[0]?.normalizedPayload?.['customCoverUrl'],
    'data:image/png;base64,Zm9v'
  );

  await app.close();
});

void test('sync push preserves newer custom cover during stale mixed-state replay', async () => {
  class StaleMixedCoverSyncClient extends FakeSyncClient {
    constructor() {
      super();
      this.seedGame({
        igdbGameId: '1001',
        platformIgdbId: 130,
        title: 'Stale Mixed Cover Game',
        platform: 'Switch',
        listType: 'collection',
        updatedAt: '2026-03-22T12:00:00.000Z',
        coverUrl: 'https://cdn.thegamesdb.net/images/original/boxart/front/99998-1.jpg',
        coverSource: 'thegamesdb',
        customCoverUrl: 'https://images.example.com/current-custom-cover.jpg',
      });
    }
  }

  class StaleMixedCoverPool extends FakePool {
    override connect(): Promise<StaleMixedCoverSyncClient> {
      return Promise.resolve(new StaleMixedCoverSyncClient());
    }
  }

  const app = fastifyFactory({ logger: false });
  await registerSyncRoutes(app, new StaleMixedCoverPool() as never);

  const response = await app.inject({
    method: 'POST',
    url: '/v1/sync/push',
    payload: {
      operations: [
        {
          opId: 'op-cover-custom-stale-mixed-1',
          entityType: 'game',
          operation: 'upsert',
          payload: {
            igdbGameId: '1001',
            platformIgdbId: 130,
            title: 'Stale Mixed Cover Game',
            platform: 'Switch',
            listType: 'collection',
            updatedAt: '2026-03-20T12:00:00.000Z',
            coverUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/co1mixed.jpg',
            coverSource: 'thegamesdb',
            customCoverUrl: null,
          },
          clientTimestamp: '2026-03-22T12:05:00.000Z',
        },
      ],
    },
  });

  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body) as {
    results: Array<{ normalizedPayload?: Record<string, unknown> }>;
  };
  assert.equal(
    body.results[0]?.normalizedPayload?.['coverUrl'],
    'https://cdn.thegamesdb.net/images/original/boxart/front/99998-1.jpg'
  );
  assert.equal(body.results[0]?.normalizedPayload?.['coverSource'], 'thegamesdb');
  assert.equal(
    body.results[0]?.normalizedPayload?.['customCoverUrl'],
    'https://images.example.com/current-custom-cover.jpg'
  );

  await app.close();
});

void test('sync push preserves existing cover metadata when newer payload omits cover fields', async () => {
  class OmittedCoverSyncClient extends FakeSyncClient {
    constructor() {
      super();
      this.seedGame({
        igdbGameId: '2000',
        platformIgdbId: 48,
        title: 'Cover Preserve Game',
        platform: 'PlayStation 4',
        listType: 'collection',
        updatedAt: '2026-03-22T12:00:00.000Z',
        coverUrl: 'https://cdn.thegamesdb.net/images/original/boxart/front/77777-1.jpg',
        coverSource: 'thegamesdb',
        customCoverUrl: 'data:image/png;base64,YmFy',
      });
    }
  }

  class OmittedCoverPool extends FakePool {
    override connect(): Promise<OmittedCoverSyncClient> {
      return Promise.resolve(new OmittedCoverSyncClient());
    }
  }

  const app = fastifyFactory({ logger: false });
  await registerSyncRoutes(app, new OmittedCoverPool() as never);

  const response = await app.inject({
    method: 'POST',
    url: '/v1/sync/push',
    payload: {
      operations: [
        {
          opId: 'op-cover-omit-1',
          entityType: 'game',
          operation: 'upsert',
          payload: {
            igdbGameId: '2000',
            platformIgdbId: 48,
            title: 'Cover Preserve Game',
            platform: 'PlayStation 4',
            listType: 'collection',
            updatedAt: '2026-03-22T12:05:00.000Z',
            notes: 'Updated without cover fields',
          },
          clientTimestamp: '2026-03-22T12:06:00.000Z',
        },
      ],
    },
  });

  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body) as {
    results: Array<{ normalizedPayload?: Record<string, unknown> }>;
  };
  assert.equal(
    body.results[0]?.normalizedPayload?.['coverUrl'],
    'https://cdn.thegamesdb.net/images/original/boxart/front/77777-1.jpg'
  );
  assert.equal(body.results[0]?.normalizedPayload?.['coverSource'], 'thegamesdb');
  assert.equal(
    body.results[0]?.normalizedPayload?.['customCoverUrl'],
    'data:image/png;base64,YmFy'
  );

  await app.close();
});

void test('sync game upsert SQL preserves unified pricing fields on conflict', async () => {
  let capturedInsertSql = '';

  class SqlCaptureSyncClient extends FakeSyncClient {
    override query(sql: string, params: unknown[] = []): Promise<{ rows: unknown[] }> {
      const normalized = sql.replace(/\s+/g, ' ').trim().toLowerCase();
      if (normalized.startsWith('insert into games')) {
        capturedInsertSql = sql;
      }
      return super.query(sql, params);
    }
  }

  class SqlCapturePool extends FakePool {
    override connect(): Promise<SqlCaptureSyncClient> {
      return Promise.resolve(new SqlCaptureSyncClient());
    }
  }

  const app = fastifyFactory({ logger: false });
  await registerSyncRoutes(app, new SqlCapturePool() as never);

  const response = await app.inject({
    method: 'POST',
    url: '/v1/sync/push',
    payload: {
      operations: [
        {
          opId: 'op-sql-pricing-1',
          entityType: 'game',
          operation: 'upsert',
          payload: {
            igdbGameId: '321',
            platformIgdbId: 6,
            title: 'Pricing SQL Check',
            platform: 'PC',
            listType: 'wishlist',
          },
          clientTimestamp: '2026-01-01T00:00:00.000Z',
        },
      ],
    },
  });

  assert.equal(response.statusCode, 200);
  assert.equal(capturedInsertSql.includes("'priceSource'"), true);
  assert.equal(capturedInsertSql.includes("'priceFetchedAt'"), true);
  // Fetch dates the server writes survive pushes from clients that don't send them.
  assert.equal(capturedInsertSql.includes("'hltbFetchedAt'"), true);
  assert.equal(capturedInsertSql.includes("'reviewFetchedAt'"), true);
  assert.equal(capturedInsertSql.includes("'priceAmount'"), true);
  assert.equal(capturedInsertSql.includes("'priceCurrency'"), true);
  assert.equal(capturedInsertSql.includes("'priceRegularAmount'"), true);
  assert.equal(capturedInsertSql.includes("'priceDiscountPercent'"), true);
  assert.equal(capturedInsertSql.includes("'priceIsFree'"), true);
  assert.equal(capturedInsertSql.includes("'priceUrl'"), true);
  // Steam's price lock is kept; the removed psprices scrape fields aren't carried any more.
  assert.equal(capturedInsertSql.includes("'psPricesMatchLocked'"), true);
  assert.equal(capturedInsertSql.includes("'psPricesUrl'"), false);
  assert.equal(capturedInsertSql.includes("'psPricesCandidates'"), false);
  assert.equal(capturedInsertSql.includes("'hltbMatchQueryTitle'"), true);
  assert.equal(capturedInsertSql.includes("'hltbMatchQueryReleaseYear'"), true);
  assert.equal(capturedInsertSql.includes("'hltbMatchQueryPlatform'"), true);
  assert.equal(capturedInsertSql.includes("'reviewMatchQueryTitle'"), true);
  assert.equal(capturedInsertSql.includes("'reviewMatchQueryReleaseYear'"), true);
  assert.equal(capturedInsertSql.includes("'reviewMatchQueryPlatform'"), true);
  assert.equal(capturedInsertSql.includes("'reviewMatchPlatformIgdbId'"), true);
  assert.equal(capturedInsertSql.includes("'reviewMatchMobygamesGameId'"), true);
  assert.equal(capturedInsertSql.includes("'coverUrl'"), true);
  assert.equal(capturedInsertSql.includes("'coverSource'"), true);
  assert.equal(capturedInsertSql.includes("'customCoverUrl'"), true);
  // Never COALESCE: with the key on neither side that writes a null, which clients push as a clear.
  assert.equal(capturedInsertSql.includes("COALESCE(EXCLUDED.payload -> 'priority'"), false);
  assert.match(
    capturedInsertSql.replace(/\s+/g, ' '),
    /CASE WHEN games\.payload \? 'priority' THEN jsonb_build_object\('priority', games\.payload -> 'priority'\) ELSE '\{\}'::jsonb END \|\| CASE WHEN games\.payload \? 'copies' THEN jsonb_build_object\('copies', games\.payload -> 'copies'\) ELSE '\{\}'::jsonb END \|\| CASE WHEN games\.payload \? 'completedAt' AND EXCLUDED\.payload ->> 'status' IN \('completed', 'replay'\) THEN jsonb_build_object\('completedAt', games\.payload -> 'completedAt'\) ELSE '\{\}'::jsonb END \|\| EXCLUDED\.payload \|\|/
  );
  // sourceCopies is server-owned: dropped from what the client sends, stored value wins while the
  // game stays in the Collection, cleared when the push moves it out.
  assert.equal(capturedInsertSql.includes("$3::jsonb - 'sourceCopies'"), true);
  assert.equal(capturedInsertSql.includes("EXCLUDED.payload -> 'sourceCopies'"), false);
  assert.match(
    capturedInsertSql.replace(/\s+/g, ' '),
    /\|\| CASE WHEN EXCLUDED\.payload ->> 'listType' = 'collection' AND games\.payload \? 'sourceCopies' THEN jsonb_build_object\('sourceCopies', games\.payload -> 'sourceCopies'\) ELSE jsonb_build_object\('sourceCopies', 'null'::jsonb\) END \), updated_at = NOW\(\)/
  );

  await app.close();
});

void test('sync push normalizes priority and leaves a missing one out of the payload', async () => {
  const app = await createSyncApp();
  const push = async (fields: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const response = await app.inject({
      method: 'POST',
      url: '/v1/sync/push',
      payload: {
        operations: [
          {
            opId: `op-priority-${JSON.stringify(fields)}`,
            entityType: 'game',
            operation: 'upsert',
            payload: {
              igdbGameId: '126',
              platformIgdbId: 6,
              title: 'Game',
              platform: 'PC (Microsoft Windows)',
              listType: 'collection',
              ...fields,
            },
            clientTimestamp: '2026-01-01T00:00:00.000Z',
          },
        ],
      },
    });
    assert.equal(response.statusCode, 200);
    const body = JSON.parse(response.body) as {
      results: Array<{ normalizedPayload?: Record<string, unknown> }>;
    };
    return body.results[0]?.normalizedPayload ?? {};
  };

  for (const priority of ['high', 'medium', 'low', null]) {
    assert.equal((await push({ priority }))['priority'], priority);
  }

  assert.equal((await push({ priority: 'max' }))['priority'], null);
  // An outdated client sends no priority: the upsert must see it as absent, not cleared.
  assert.equal('priority' in (await push({})), false);

  await app.close();
});

function parsePayload(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    return JSON.parse(value) as Record<string, unknown>;
  }

  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }

  return {};
}
