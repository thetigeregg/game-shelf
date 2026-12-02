import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import {
  MAX_THROTTLED_RETRIES,
  PopularityIngestService,
  type PopularityIngestServiceOptions,
  type PopularityIngestSummary,
  throttledRetryDelayMs,
} from './ingest-service.js';

type QueryHandler = (sql: string, params: unknown[] | undefined) => QueryResult<QueryResultRow>;

interface RecordedQuery {
  sql: string;
  params: unknown[] | undefined;
}

function toRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  return input.url;
}

function queryResult<T extends QueryResultRow>(rows: T[], rowCount = rows.length): QueryResult<T> {
  return {
    command: 'SELECT',
    rowCount,
    oid: 0,
    fields: [],
    rows,
  };
}

function normalizeSql(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim().toLowerCase();
}

class PoolClientMock {
  public readonly queries: RecordedQuery[] = [];

  constructor(private readonly handler: QueryHandler) {}

  query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    params?: unknown[]
  ): Promise<QueryResult<T>> {
    this.queries.push({ sql, params });
    return Promise.resolve(this.handler(sql, params) as QueryResult<T>);
  }

  release(): void {}
}

class PoolMock {
  private readonly client: PoolClientMock;

  constructor(handler: QueryHandler) {
    this.client = new PoolClientMock(handler);
  }

  connect(): Promise<PoolClient> {
    return Promise.resolve(this.client as unknown as PoolClient);
  }

  getQueries(): RecordedQuery[] {
    return this.client.queries;
  }
}

function baseOptions(
  overrides: Partial<PopularityIngestServiceOptions> = {}
): PopularityIngestServiceOptions {
  return {
    enabled: true,
    signalLimit: 100,
    twitchClientId: 'client-id',
    twitchClientSecret: 'secret',
    requestTimeoutMs: 5_000,
    maxRequestsPerSecond: 10_000,
    ...overrides,
  };
}

void test('runOnce returns disabled summary when ingest is disabled', async () => {
  let connectCalled = false;
  const pool = {
    connect: () => {
      connectCalled = true;
      return Promise.reject(new Error('connect should not be called when ingest is disabled'));
    },
  } as unknown as Pool;

  let fetchCalls = 0;
  const fetchMock: typeof fetch = () => {
    fetchCalls += 1;
    return Promise.resolve(new Response('{}', { status: 200 }));
  };

  const service = new PopularityIngestService(pool, baseOptions({ enabled: false }), fetchMock);

  const summary = await service.runOnce();

  assert.equal(summary.enabled, false);
  assert.equal(summary.fetchedTypes, 0);
  assert.equal(summary.fetchedSignals, 0);
  assert.equal(summary.upsertedSignals, 0);
  assert.equal(summary.missingGamesDiscovered, 0);
  assert.equal(summary.gamesInserted, 0);
  assert.equal(summary.scoresUpdated, 0);
  assert.equal(connectCalled, false);
  assert.equal(fetchCalls, 0);
});

void test('runOnce resolves type ids, dedupes primitives, and rebuilds feed scores', async () => {
  const rebuildParams: unknown[][] = [];
  const upsertParams: unknown[][] = [];
  const pruneSql: string[] = [];
  const pool = new PoolMock((sql, params) => {
    const normalized = normalizeSql(sql);

    if (normalized.startsWith('select pg_try_advisory_lock')) {
      return queryResult([{ acquired: true }]);
    }

    if (normalized.startsWith('select pg_advisory_unlock')) {
      return queryResult([{ pg_advisory_unlock: true }]);
    }

    if (normalized.startsWith('delete from game_popularity')) {
      pruneSql.push(normalized);
      return queryResult([], 0);
    }

    if (normalized.startsWith('with incoming as')) {
      upsertParams.push(params ?? []);
      return queryResult([], 3);
    }

    if (
      normalized.startsWith(
        'select igdb_game_id, platform_igdb_id from games where igdb_game_id = any'
      )
    ) {
      return queryResult([
        { igdb_game_id: '10', platform_igdb_id: 6 },
        { igdb_game_id: '11', platform_igdb_id: 6 },
      ]);
    }

    if (
      normalized.startsWith('with typed as (') &&
      normalized.includes('update games as g set payload = merged.next_payload')
    ) {
      return queryResult([], 2);
    }

    if (normalized.startsWith('with feed_signals as')) {
      rebuildParams.push(params ?? []);
      return queryResult([], 2);
    }

    throw new Error(`Unexpected SQL in test: ${sql}`);
  });

  const fetchMock: typeof fetch = (input, init) => {
    const url = toRequestUrl(input);
    if (url.includes('/oauth2/token')) {
      return Promise.resolve(
        new Response(JSON.stringify({ access_token: 'token-1', expires_in: 3600 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    }

    if (url.endsWith('/v4/popularity_types')) {
      return Promise.resolve(
        new Response(JSON.stringify([{ id: 1 }, { id: 2 }]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    }

    if (url.endsWith('/v4/popularity_primitives')) {
      const body = typeof init?.body === 'string' ? init.body : '';
      if (body.includes('where popularity_type = 1')) {
        return Promise.resolve(
          new Response(
            JSON.stringify([
              { game_id: 10, popularity_type: 1, value: 10 },
              { game_id: 10, popularity_type: 1, value: 99 },
              { game_id: 11, popularity_type: 1, value: 50, calculated_at: 1_764_201_600 },
            ]),
            {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }
          )
        );
      }

      return Promise.resolve(
        new Response(JSON.stringify([{ game_id: 11, popularity_type: 2, value: 40 }]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    }

    if (url.endsWith('/v4/games')) {
      return Promise.resolve(
        new Response(
          JSON.stringify([
            {
              id: 10,
              name: 'Ten',
              game_type: { type: 'main_game' },
              platforms: [{ id: 6, name: 'PC' }],
            },
            {
              id: 11,
              name: 'Eleven',
              game_type: { type: 'main_game' },
              platforms: [{ id: 6, name: 'PC' }],
            },
          ]),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        )
      );
    }

    if (url.endsWith('/v4/website_types')) {
      return Promise.resolve(
        new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    }

    return Promise.reject(new Error(`Unexpected fetch URL in test: ${url}`));
  };

  const service = new PopularityIngestService(pool as unknown as Pool, baseOptions(), fetchMock);

  const summary = await service.runOnce();

  assert.equal(summary.enabled, true);
  assert.equal(summary.fetchedTypes, 2);
  assert.equal(summary.fetchedSignals, 4);
  assert.equal(summary.upsertedSignals, 3);
  assert.equal(summary.missingGamesDiscovered, 0);
  assert.equal(summary.gamesInserted, 0);
  assert.equal(summary.scoresUpdated, 2);
  assert.equal(summary.retryAfterSeconds, null);

  assert.equal(upsertParams.length, 1);
  const [gameIds, types, values, calculatedAts, fetchedAt] = upsertParams[0] ?? [];
  assert.deepEqual(gameIds, ['10', '11', '11']);
  assert.deepEqual(types, [1, 1, 2]);
  assert.deepEqual(values, [99, 50, 40]);
  // IGDB's own timestamp, so a value it stopped updating isn't taken for new.
  assert.deepEqual(calculatedAts, [null, '2025-11-27T00:00:00.000Z', null]);

  // Scores are rebuilt from exactly the rows this run fetched.
  assert.equal(rebuildParams.length, 1);
  assert.equal(rebuildParams[0]?.[2], fetchedAt);

  assert.equal(pruneSql.length, 2);
  assert.ok(pruneSql[0]?.startsWith('delete from game_popularity_history'));
});

void test('runOnce carries websites and steam app ids into refreshed game payloads', async () => {
  let refreshPayloadJson = '';

  const pool = new PoolMock((sql, params) => {
    const normalized = normalizeSql(sql);

    if (normalized.startsWith('select pg_try_advisory_lock')) {
      return queryResult([{ acquired: true }]);
    }

    if (normalized.startsWith('select pg_advisory_unlock')) {
      return queryResult([{ pg_advisory_unlock: true }]);
    }

    if (normalized.startsWith('delete from game_popularity')) {
      return queryResult([], 0);
    }

    if (normalized.startsWith('with incoming as')) {
      return queryResult([], 1);
    }

    if (
      normalized.startsWith(
        'select igdb_game_id, platform_igdb_id from games where igdb_game_id = any'
      )
    ) {
      return queryResult([{ igdb_game_id: '10', platform_igdb_id: 6 }]);
    }

    if (
      normalized.startsWith('with typed as (') &&
      normalized.includes('update games as g set payload = merged.next_payload')
    ) {
      const payloadParam = params?.[2];
      refreshPayloadJson = typeof payloadParam === 'string' ? payloadParam : '';
      return queryResult([], 1);
    }

    if (normalized.startsWith('with feed_signals as')) {
      return queryResult([], 1);
    }

    throw new Error(`Unexpected SQL in test: ${sql}`);
  });

  const fetchMock: typeof fetch = (input, init) => {
    const url = toRequestUrl(input);
    if (url.includes('/oauth2/token')) {
      return Promise.resolve(
        new Response(JSON.stringify({ access_token: 'token-1', expires_in: 3600 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    }

    if (url.endsWith('/v4/popularity_types')) {
      return Promise.resolve(
        new Response(JSON.stringify([{ id: 1 }]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    }

    if (url.endsWith('/v4/popularity_primitives')) {
      return Promise.resolve(
        new Response(JSON.stringify([{ game_id: 10, popularity_type: 1, value: 99 }]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    }

    if (url.endsWith('/v4/website_types')) {
      return Promise.resolve(
        new Response(
          JSON.stringify([
            { id: 13, type: 'Steam' },
            { id: 17, type: 'GOG' },
          ]),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        )
      );
    }

    if (url.endsWith('/v4/games')) {
      const body = typeof init?.body === 'string' ? init.body : '';
      if (!body.includes('websites.type') || body.includes('external_games.')) {
        throw new Error('Expected website fields in IGDB game metadata query');
      }

      return Promise.resolve(
        new Response(
          JSON.stringify([
            {
              id: 10,
              name: 'Ten',
              game_type: { type: 'main_game' },
              platforms: [{ id: 6, name: 'PC' }],
              websites: [
                { type: 13, url: 'https://store.steampowered.com/app/480/Spacewar/' },
                { type: 17, url: 'https://www.gog.com/en/game/ten', trusted: true },
              ],
            },
          ]),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        )
      );
    }

    return Promise.reject(new Error(`Unexpected fetch URL in test: ${url}`));
  };

  const service = new PopularityIngestService(pool as unknown as Pool, baseOptions(), fetchMock);
  const summary = await service.runOnce();

  assert.equal(summary.enabled, true);
  assert.match(refreshPayloadJson, /"steamAppId":480/);
  assert.match(refreshPayloadJson, /"websites"/);
  assert.match(refreshPayloadJson, /store\.steampowered\.com\/app\/480/);
  assert.match(refreshPayloadJson, /gog\.com\/en\/game\/ten/);
});

void test('runOnce batches signal upserts in 500-row chunks', async () => {
  let popularityTypesFetchCount = 0;
  let signalUpsertQueryCount = 0;

  const pool = new PoolMock((sql, params) => {
    const normalized = normalizeSql(sql);

    if (normalized.startsWith('select pg_try_advisory_lock')) {
      return queryResult([{ acquired: true }]);
    }

    if (normalized.startsWith('select pg_advisory_unlock')) {
      return queryResult([{ pg_advisory_unlock: true }]);
    }

    if (normalized.startsWith('delete from game_popularity')) {
      return queryResult([], 0);
    }

    if (normalized.startsWith('with incoming as')) {
      signalUpsertQueryCount += 1;
      return queryResult([], 1);
    }

    if (
      normalized.startsWith(
        'select igdb_game_id, platform_igdb_id from games where igdb_game_id = any'
      )
    ) {
      const gameIds = Array.isArray(params?.[0])
        ? params[0].filter((value): value is string => typeof value === 'string')
        : [];
      return queryResult(gameIds.map((gameId) => ({ igdb_game_id: gameId, platform_igdb_id: 6 })));
    }

    if (
      normalized.startsWith('with typed as (') &&
      normalized.includes('update games as g set payload = merged.next_payload')
    ) {
      return queryResult([], 250);
    }

    if (normalized.startsWith('with feed_signals as')) {
      return queryResult([], 501);
    }

    throw new Error(`Unexpected SQL in batching test: ${sql}`);
  });

  const fetchMock: typeof fetch = (input, init) => {
    const url = toRequestUrl(input);

    if (url.includes('/oauth2/token')) {
      return Promise.resolve(
        new Response(JSON.stringify({ access_token: 'token-1', expires_in: 3600 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    }

    if (url.endsWith('/v4/popularity_types')) {
      popularityTypesFetchCount += 1;
      return Promise.resolve(
        new Response(JSON.stringify([{ id: 7 }]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    }

    if (url.endsWith('/v4/popularity_primitives')) {
      const rows = Array.from({ length: 501 }, (_unused, index) => ({
        game_id: index + 1,
        popularity_type: 7,
        value: 1000 - index,
      }));
      return Promise.resolve(
        new Response(JSON.stringify(rows), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    }

    if (url.endsWith('/v4/games')) {
      const body = typeof init?.body === 'string' ? init.body : '';
      const match = body.match(/where id = \(([^)]+)\);/);
      const ids = match
        ? match[1]
            .split(',')
            .map((value) => Number.parseInt(value.trim(), 10))
            .filter((value) => Number.isInteger(value) && value > 0)
        : [];
      const games = ids.map((id) => ({
        id,
        name: `Game ${String(id)}`,
        game_type: { type: 'main_game' },
        platforms: [{ id: 6, name: 'PC' }],
      }));
      return Promise.resolve(
        new Response(JSON.stringify(games), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    }

    if (url.endsWith('/v4/website_types')) {
      return Promise.resolve(
        new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    }

    return Promise.reject(new Error(`Unexpected fetch URL in batching test: ${url}`));
  };

  const service = new PopularityIngestService(
    pool as unknown as Pool,
    baseOptions({ sourceTypeIds: [7], signalLimit: 501 }),
    fetchMock
  );

  const summary = await service.runOnce();

  assert.equal(popularityTypesFetchCount, 0);
  assert.equal(summary.upsertedSignals, 501);
  assert.equal(signalUpsertQueryCount, 2);
  assert.equal(summary.scoresUpdated, 501);
});

void test('runOnce exits early when advisory lock is unavailable', async () => {
  let fetchCalls = 0;
  const pool = new PoolMock((sql) => {
    const normalized = normalizeSql(sql);

    if (normalized.startsWith('select pg_try_advisory_lock')) {
      return queryResult([{ acquired: false }]);
    }

    throw new Error(`Unexpected SQL when lock is unavailable: ${sql}`);
  });

  const fetchMock: typeof fetch = () => {
    fetchCalls += 1;
    return Promise.resolve(new Response('{}', { status: 200 }));
  };

  const service = new PopularityIngestService(pool as unknown as Pool, baseOptions(), fetchMock);

  const summary = await service.runOnce();

  assert.equal(summary.enabled, true);
  assert.equal(summary.fetchedTypes, 0);
  assert.equal(summary.fetchedSignals, 0);
  assert.equal(summary.upsertedSignals, 0);
  assert.equal(summary.missingGamesDiscovered, 0);
  assert.equal(summary.gamesInserted, 0);
  assert.equal(summary.scoresUpdated, 0);
  assert.equal(fetchCalls, 0);
});

void test('runOnce handles invalid sourceTypeIds by returning empty type summary', async () => {
  const pool = new PoolMock((sql) => {
    const normalized = normalizeSql(sql);

    if (normalized.startsWith('select pg_try_advisory_lock')) {
      return queryResult([{ acquired: true }]);
    }

    if (normalized.startsWith('select pg_advisory_unlock')) {
      return queryResult([{ pg_advisory_unlock: true }]);
    }

    throw new Error(`Unexpected SQL for invalid sourceTypeIds test: ${sql}`);
  });

  let fetchCalls = 0;
  const fetchMock: typeof fetch = () => {
    fetchCalls += 1;
    return Promise.resolve(new Response('{}', { status: 200 }));
  };

  const service = new PopularityIngestService(
    pool as unknown as Pool,
    baseOptions({ sourceTypeIds: [0, -1, 2.5] }),
    fetchMock
  );

  const summary = await service.runOnce();

  assert.equal(summary.enabled, true);
  assert.equal(summary.fetchedTypes, 0);
  assert.equal(summary.fetchedSignals, 0);
  assert.equal(summary.upsertedSignals, 0);
  assert.equal(summary.missingGamesDiscovered, 0);
  assert.equal(summary.gamesInserted, 0);
  assert.equal(summary.scoresUpdated, 0);
  assert.equal(fetchCalls, 0);
});

void test('runOnce returns zero-signal summary when primitive rows normalize to empty', async () => {
  const pool = new PoolMock((sql) => {
    const normalized = normalizeSql(sql);

    if (normalized.startsWith('select pg_try_advisory_lock')) {
      return queryResult([{ acquired: true }]);
    }

    if (normalized.startsWith('select pg_advisory_unlock')) {
      return queryResult([{ pg_advisory_unlock: true }]);
    }

    throw new Error(`Unexpected SQL for empty primitives test: ${sql}`);
  });

  const fetchMock: typeof fetch = (input) => {
    const url = toRequestUrl(input);

    if (url.includes('/oauth2/token')) {
      return Promise.resolve(
        new Response(JSON.stringify({ access_token: 'token-1', expires_in: 3600 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    }

    if (url.endsWith('/v4/popularity_primitives')) {
      return Promise.resolve(
        new Response(JSON.stringify([{ game_id: 0, popularity_type: 7, value: 'bad' }]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    }

    return Promise.reject(new Error(`Unexpected fetch URL for empty primitives test: ${url}`));
  };

  const service = new PopularityIngestService(
    pool as unknown as Pool,
    baseOptions({ sourceTypeIds: [7] }),
    fetchMock
  );

  const summary = await service.runOnce();

  assert.equal(summary.enabled, true);
  assert.equal(summary.fetchedTypes, 1);
  assert.equal(summary.fetchedSignals, 0);
  assert.equal(summary.upsertedSignals, 0);
  assert.equal(summary.missingGamesDiscovered, 0);
  assert.equal(summary.gamesInserted, 0);
  assert.equal(summary.scoresUpdated, 0);
});

void test('runOnce inserts missing game platforms and updates scores', async () => {
  const pool = new PoolMock((sql, params) => {
    const normalized = normalizeSql(sql);

    if (normalized.startsWith('select pg_try_advisory_lock')) {
      return queryResult([{ acquired: true }]);
    }

    if (normalized.startsWith('select pg_advisory_unlock')) {
      return queryResult([{ pg_advisory_unlock: true }]);
    }

    if (normalized.startsWith('delete from game_popularity')) {
      return queryResult([], 0);
    }

    if (normalized.startsWith('with incoming as')) {
      return queryResult([], 1);
    }

    if (
      normalized.startsWith(
        'select igdb_game_id, platform_igdb_id from games where igdb_game_id = any'
      )
    ) {
      return queryResult([]);
    }

    if (
      normalized.includes('insert into games (igdb_game_id, platform_igdb_id, payload, updated_at)')
    ) {
      const payload = typeof params?.[2] === 'string' ? params[2] : '';
      assert.ok(payload.includes('"gameType":"main_game"'));
      assert.ok(payload.includes('"summary":"A detailed summary"'));
      assert.ok(payload.includes('"storyline":"A detailed storyline"'));
      assert.ok(payload.includes('"genres":["Action","Adventure"]'));
      assert.ok(payload.includes('"collections":["Series Collection"]'));
      assert.ok(payload.includes('"franchises":["Series Franchise"]'));
      assert.ok(payload.includes('"similarGameIgdbIds":["22","33"]'));
      assert.ok(payload.includes('"developers":["Studio One"]'));
      assert.ok(payload.includes('"publishers":["Publisher Two"]'));
      assert.ok(!payload.includes('"rating":'));
      return queryResult([], 1);
    }

    if (normalized.startsWith('with feed_signals as')) {
      return queryResult([], 1);
    }

    throw new Error(`Unexpected SQL for missing game insert test: ${sql}`);
  });

  const fetchMock: typeof fetch = (input) => {
    const url = toRequestUrl(input);

    if (url.includes('/oauth2/token')) {
      return Promise.resolve(
        new Response(JSON.stringify({ access_token: 'token-1', expires_in: 3600 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    }

    if (url.endsWith('/v4/popularity_primitives')) {
      return Promise.resolve(
        new Response(JSON.stringify([{ game_id: 10, popularity_type: 7, value: 90 }]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    }

    if (url.endsWith('/v4/games')) {
      return Promise.resolve(
        new Response(
          JSON.stringify([
            {
              id: 10,
              name: 'New Game',
              summary: 'A detailed summary',
              storyline: 'A detailed storyline',
              first_release_date: 1_700_000_000,
              platforms: [{ id: 6, name: 'PC' }],
              genres: [{ name: 'Action' }, { name: 'Adventure' }],
              collections: [{ name: 'Series Collection' }],
              franchises: [{ name: 'Series Franchise' }],
              similar_games: [22, 33],
              involved_companies: [
                {
                  developer: true,
                  publisher: false,
                  company: { name: 'Studio One' },
                },
                {
                  developer: false,
                  publisher: true,
                  company: { name: 'Publisher Two' },
                },
              ],
            },
          ]),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        )
      );
    }

    if (url.endsWith('/v4/website_types')) {
      return Promise.resolve(new Response(JSON.stringify([]), { status: 200 }));
    }

    return Promise.reject(new Error(`Unexpected fetch URL for missing game insert test: ${url}`));
  };

  const service = new PopularityIngestService(
    pool as unknown as Pool,
    baseOptions({ sourceTypeIds: [7], signalLimit: 1 }),
    fetchMock
  );

  const summary = await service.runOnce();

  assert.equal(summary.enabled, true);
  assert.equal(summary.fetchedTypes, 1);
  assert.equal(summary.fetchedSignals, 1);
  assert.equal(summary.upsertedSignals, 1);
  assert.equal(summary.missingGamesDiscovered, 1);
  assert.equal(summary.gamesInserted, 1);
  assert.equal(summary.scoresUpdated, 1);
});

void test('runOnce refreshes existing game payloads before recomputing scores', async () => {
  let existingGamesRefreshCount = 0;

  const pool = new PoolMock((sql, params) => {
    const normalized = normalizeSql(sql);

    if (normalized.startsWith('select pg_try_advisory_lock')) {
      return queryResult([{ acquired: true }]);
    }

    if (normalized.startsWith('select pg_advisory_unlock')) {
      return queryResult([{ pg_advisory_unlock: true }]);
    }

    if (normalized.startsWith('delete from game_popularity')) {
      return queryResult([], 0);
    }

    if (normalized.startsWith('with incoming as')) {
      return queryResult([], 1);
    }

    if (
      normalized.startsWith(
        'select igdb_game_id, platform_igdb_id from games where igdb_game_id = any'
      )
    ) {
      return queryResult([{ igdb_game_id: '347668', platform_igdb_id: 6 }]);
    }

    if (
      normalized.startsWith('with typed as (') &&
      normalized.includes('update games as g set payload = merged.next_payload')
    ) {
      existingGamesRefreshCount += 1;
      const payload = typeof params?.[2] === 'string' ? params[2] : '';
      assert.ok(payload.includes('"title":"Resident Evil Requiem"'));
      assert.ok(payload.includes('"coverUrl":null'));
      assert.ok(payload.includes('"releaseDate":"2026-02-27T00:00:00.000Z"'));
      assert.ok(payload.includes('"first_release_date":1772150400'));
      // IGDB's score must never land in `rating`, the user's own star rating.
      assert.ok(payload.includes('"igdbRating":89.06299654196357'));
      assert.ok(!payload.includes('"rating":'));
      // Case-sensitive checks on the raw SQL: JSON keys and listType values are exact.
      assert.ok(
        sql.includes(
          "THEN g.payload || (typed.payload - '{coverUrl,coverSource,customCoverUrl,rating}'::text[])"
        )
      );
      assert.ok(sql.includes("IN ('collection', 'wishlist')"));
      // Rows the user doesn't own drop the legacy IGDB `rating`.
      assert.ok(sql.includes("THEN (g.payload - 'rating' - typed.cleared) || typed.payload"));
      assert.ok(
        sql.includes(
          "ELSE (g.payload - 'rating' - typed.cleared)\n                || (typed.payload - '{coverUrl,coverSource,customCoverUrl}'::text[])"
        )
      );
      assert.ok(payload.includes('"total_rating_count":115'));
      assert.ok(payload.includes('"totalRatingCount":115'));
      assert.ok(payload.includes('"hypes":309'));
      assert.ok(!payload.includes('"follows"'));
      assert.ok(payload.includes('"parent_game":null'));
      assert.ok(payload.includes('"parentGame":null'));
      assert.ok(payload.includes('"version_parent":null'));
      assert.ok(payload.includes('"versionParent":null'));
      assert.equal(
        params?.[3],
        JSON.stringify(['parent_game', 'parentGame', 'version_parent', 'versionParent'])
      );
      assert.ok(payload.includes('"gameType":"main_game"'));
      assert.ok(!payload.includes('"platform":"PC"'));
      assert.ok(!payload.includes('"platformIgdbId":6'));
      assert.ok(!payload.includes('"platformOptions"'));
      assert.ok(!payload.includes('"platforms"'));
      assert.ok(!payload.includes('"summary"'));
      assert.ok(!payload.includes('"storyline"'));
      assert.ok(payload.includes('"releaseYear":2026'));
      return queryResult([], 1);
    }

    if (
      normalized.includes('insert into games (igdb_game_id, platform_igdb_id, payload, updated_at)')
    ) {
      throw new Error(`Did not expect missing-game insert SQL in refresh test: ${sql}`);
    }

    if (normalized.startsWith('with feed_signals as')) {
      return queryResult([], 1);
    }

    throw new Error(`Unexpected SQL for existing game refresh test: ${sql}`);
  });

  const fetchMock: typeof fetch = (input) => {
    const url = toRequestUrl(input);

    if (url.includes('/oauth2/token')) {
      return Promise.resolve(
        new Response(JSON.stringify({ access_token: 'token-1', expires_in: 3600 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    }

    if (url.endsWith('/v4/popularity_primitives')) {
      return Promise.resolve(
        new Response(
          JSON.stringify([{ game_id: 347668, popularity_type: 34, value: 0.043734385195718 }]),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        )
      );
    }

    if (url.endsWith('/v4/games')) {
      return Promise.resolve(
        new Response(
          JSON.stringify([
            {
              id: 347668,
              name: 'Resident Evil Requiem',
              first_release_date: 1_772_150_400,
              total_rating_count: 115,
              hypes: 309,
              rating: 89.06299654196357,
              game_type: { type: 'main_game' },
              platforms: [{ id: 6, name: 'PC' }],
            },
          ]),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        )
      );
    }

    if (url.endsWith('/v4/website_types')) {
      return Promise.resolve(new Response(JSON.stringify([]), { status: 200 }));
    }

    return Promise.reject(new Error(`Unexpected fetch URL for existing game refresh test: ${url}`));
  };

  const service = new PopularityIngestService(
    pool as unknown as Pool,
    baseOptions({ sourceTypeIds: [34], signalLimit: 1 }),
    fetchMock
  );

  const summary = await service.runOnce();

  assert.equal(summary.enabled, true);
  assert.equal(summary.fetchedTypes, 1);
  assert.equal(summary.fetchedSignals, 1);
  assert.equal(summary.upsertedSignals, 1);
  assert.equal(summary.missingGamesDiscovered, 0);
  assert.equal(summary.gamesInserted, 0);
  assert.equal(summary.scoresUpdated, 1);
  assert.equal(existingGamesRefreshCount, 1);
});

void test('runOnce refresh query preserves cover fields for non-discovery rows', async () => {
  let existingGamesRefreshCount = 0;

  const pool = new PoolMock((sql, params) => {
    const normalized = normalizeSql(sql);

    if (normalized.startsWith('select pg_try_advisory_lock')) {
      return queryResult([{ acquired: true }]);
    }

    if (normalized.startsWith('select pg_advisory_unlock')) {
      return queryResult([{ pg_advisory_unlock: true }]);
    }

    if (normalized.startsWith('delete from game_popularity')) {
      return queryResult([], 0);
    }

    if (normalized.startsWith('with incoming as')) {
      return queryResult([], 1);
    }

    if (
      normalized.startsWith(
        'select igdb_game_id, platform_igdb_id from games where igdb_game_id = any'
      )
    ) {
      return queryResult([{ igdb_game_id: '347668', platform_igdb_id: 6 }]);
    }

    if (
      normalized.startsWith('with typed as (') &&
      normalized.includes('update games as g set payload = merged.next_payload')
    ) {
      existingGamesRefreshCount += 1;
      // Only discovery-pool rows should get coverUrl/coverSource/customCoverUrl
      // refreshed automatically; collection/wishlist entries own their cover
      // choice and their star rating.
      assert.ok(normalized.includes("coalesce(g.payload ->> 'listtype', '') = 'discovery'"));
      assert.ok(
        normalized.includes(
          "typed.payload - '{coverurl,coversource,customcoverurl,rating}'::text[]"
        )
      );
      const payload = typeof params?.[2] === 'string' ? params[2] : '';
      assert.ok(payload.includes('"coverUrl"'));
      return queryResult([], 1);
    }

    if (
      normalized.includes('insert into games (igdb_game_id, platform_igdb_id, payload, updated_at)')
    ) {
      throw new Error(`Did not expect missing-game insert SQL in refresh test: ${sql}`);
    }

    if (normalized.startsWith('with feed_signals as')) {
      return queryResult([], 1);
    }

    throw new Error(`Unexpected SQL for existing game refresh test: ${sql}`);
  });

  const fetchMock: typeof fetch = (input) => {
    const url = toRequestUrl(input);

    if (url.includes('/oauth2/token')) {
      return Promise.resolve(
        new Response(JSON.stringify({ access_token: 'token-1', expires_in: 3600 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    }

    if (url.endsWith('/v4/popularity_primitives')) {
      return Promise.resolve(
        new Response(
          JSON.stringify([{ game_id: 347668, popularity_type: 34, value: 0.043734385195718 }]),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        )
      );
    }

    if (url.endsWith('/v4/games')) {
      return Promise.resolve(
        new Response(
          JSON.stringify([
            {
              id: 347668,
              name: 'Resident Evil Requiem',
              first_release_date: 1_772_150_400,
              total_rating_count: 115,
              hypes: 309,
              rating: 89.06299654196357,
              game_type: { type: 'main_game' },
              platforms: [{ id: 6, name: 'PC' }],
            },
          ]),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        )
      );
    }

    if (url.endsWith('/v4/website_types')) {
      return Promise.resolve(new Response(JSON.stringify([]), { status: 200 }));
    }

    return Promise.reject(new Error(`Unexpected fetch URL for existing game refresh test: ${url}`));
  };

  const service = new PopularityIngestService(
    pool as unknown as Pool,
    baseOptions({ sourceTypeIds: [34], signalLimit: 1 }),
    fetchMock
  );

  const summary = await service.runOnce();

  assert.equal(summary.enabled, true);
  assert.equal(summary.scoresUpdated, 1);
  assert.equal(existingGamesRefreshCount, 1);
});

void test('runOnce applies cooldown when popularity type fetch is rate limited', async () => {
  const pool = new PoolMock((sql) => {
    const normalized = normalizeSql(sql);

    if (normalized.startsWith('select pg_try_advisory_lock')) {
      return queryResult([{ acquired: true }]);
    }

    if (normalized.startsWith('select pg_advisory_unlock')) {
      return queryResult([{ pg_advisory_unlock: true }]);
    }

    throw new Error(`Unexpected SQL for popularity type rate limit test: ${sql}`);
  });

  let popularityTypesFetchCalls = 0;
  const fetchMock: typeof fetch = (input) => {
    const url = toRequestUrl(input);

    if (url.includes('/oauth2/token')) {
      return Promise.resolve(
        new Response(JSON.stringify({ access_token: 'token-1', expires_in: 3600 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    }

    if (url.endsWith('/v4/popularity_types')) {
      popularityTypesFetchCalls += 1;
      return Promise.resolve(
        new Response('rate limited', { status: 429, headers: { 'Retry-After': '120' } })
      );
    }

    return Promise.reject(
      new Error(`Unexpected fetch URL in popularity type rate limit test: ${url}`)
    );
  };

  const service = new PopularityIngestService(pool as unknown as Pool, baseOptions(), fetchMock);

  const firstSummary = await service.runOnce();
  const secondSummary = await service.runOnce();

  assert.equal(firstSummary.enabled, true);
  assert.equal(firstSummary.fetchedTypes, 0);
  assert.equal(firstSummary.fetchedSignals, 0);
  assert.equal(firstSummary.retryAfterSeconds, 120);
  assert.equal(secondSummary.enabled, true);
  assert.equal(secondSummary.fetchedTypes, 0);
  assert.equal(secondSummary.fetchedSignals, 0);
  // Still cooling down: retry when the cooldown ends, not straight away.
  assert.ok((secondSummary.retryAfterSeconds ?? 0) >= 119);
  assert.equal(popularityTypesFetchCalls, 1);
});

void test('runOnce returns partial summary when primitive fetch is rate limited', async () => {
  let signalsUpserted = 0;
  const pool = new PoolMock((sql, params) => {
    const normalized = normalizeSql(sql);

    if (normalized.startsWith('select pg_try_advisory_lock')) {
      return queryResult([{ acquired: true }]);
    }

    if (normalized.startsWith('select pg_advisory_unlock')) {
      return queryResult([{ pg_advisory_unlock: true }]);
    }

    if (normalized.startsWith('delete from game_popularity')) {
      return queryResult([], 0);
    }

    if (normalized.startsWith('with incoming as')) {
      signalsUpserted += 1;
      return queryResult([], 1);
    }

    if (
      normalized.startsWith(
        'select igdb_game_id, platform_igdb_id from games where igdb_game_id = any'
      )
    ) {
      const gameIds = Array.isArray(params?.[0])
        ? params[0].filter((value): value is string => typeof value === 'string')
        : [];
      return queryResult(gameIds.map((gameId) => ({ igdb_game_id: gameId, platform_igdb_id: 6 })));
    }

    if (
      normalized.startsWith('with typed as (') &&
      normalized.includes('update games as g set payload = merged.next_payload')
    ) {
      return queryResult([], 1);
    }

    if (normalized.startsWith('with feed_signals as')) {
      return queryResult([], 1);
    }

    throw new Error(`Unexpected SQL for primitive rate limit test: ${sql}`);
  });

  const fetchMock: typeof fetch = (input, init) => {
    const url = toRequestUrl(input);

    if (url.includes('/oauth2/token')) {
      return Promise.resolve(
        new Response(JSON.stringify({ access_token: 'token-1', expires_in: 3600 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    }

    if (url.endsWith('/v4/popularity_primitives')) {
      const body = typeof init?.body === 'string' ? init.body : '';

      if (body.includes('where popularity_type = 1')) {
        return Promise.resolve(
          new Response(JSON.stringify([{ game_id: 10, popularity_type: 1, value: 90 }]), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );
      }

      return Promise.resolve(
        new Response('rate limited', { status: 429, headers: { 'Retry-After': '30' } })
      );
    }

    if (url.endsWith('/v4/games')) {
      return Promise.resolve(
        new Response(
          JSON.stringify([
            {
              id: 10,
              name: 'Ten',
              game_type: { type: 'main_game' },
              platforms: [{ id: 6, name: 'PC' }],
            },
          ]),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        )
      );
    }

    return Promise.reject(new Error(`Unexpected fetch URL in primitive rate limit test: ${url}`));
  };

  const service = new PopularityIngestService(
    pool as unknown as Pool,
    baseOptions({ sourceTypeIds: [1, 2] }),
    fetchMock
  );

  const summary = await service.runOnce();

  assert.equal(summary.enabled, true);
  assert.equal(summary.fetchedTypes, 1);
  assert.equal(summary.fetchedSignals, 1);
  assert.equal(summary.upsertedSignals, 1);
  assert.equal(summary.scoresUpdated, 1);
  assert.ok((summary.retryAfterSeconds ?? 0) > 0);
  assert.equal(signalsUpserted, 1);
});

void test('runOnce keeps persisted signal results when game metadata fetch is rate limited', async () => {
  const pool = new PoolMock((sql) => {
    const normalized = normalizeSql(sql);

    if (normalized.startsWith('select pg_try_advisory_lock')) {
      return queryResult([{ acquired: true }]);
    }

    if (normalized.startsWith('select pg_advisory_unlock')) {
      return queryResult([{ pg_advisory_unlock: true }]);
    }

    if (normalized.startsWith('delete from game_popularity')) {
      return queryResult([], 0);
    }

    if (normalized.startsWith('with incoming as')) {
      return queryResult([], 1);
    }

    if (normalized.startsWith('with feed_signals as')) {
      return queryResult([], 1);
    }

    throw new Error(`Unexpected SQL for game metadata rate limit test: ${sql}`);
  });

  const fetchMock: typeof fetch = (input) => {
    const url = toRequestUrl(input);

    if (url.includes('/oauth2/token')) {
      return Promise.resolve(
        new Response(JSON.stringify({ access_token: 'token-1', expires_in: 3600 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    }

    if (url.endsWith('/v4/popularity_primitives')) {
      return Promise.resolve(
        new Response(JSON.stringify([{ game_id: 10, popularity_type: 7, value: 90 }]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    }

    if (url.endsWith('/v4/games')) {
      return Promise.resolve(
        new Response('rate limited', { status: 429, headers: { 'Retry-After': '45' } })
      );
    }

    if (url.endsWith('/v4/website_types')) {
      return Promise.resolve(new Response(JSON.stringify([]), { status: 200 }));
    }

    return Promise.reject(
      new Error(`Unexpected fetch URL for game metadata rate limit test: ${url}`)
    );
  };

  const service = new PopularityIngestService(
    pool as unknown as Pool,
    baseOptions({ sourceTypeIds: [7] }),
    fetchMock
  );

  const summary = await service.runOnce();

  assert.equal(summary.enabled, true);
  assert.equal(summary.fetchedTypes, 1);
  assert.equal(summary.fetchedSignals, 1);
  assert.equal(summary.upsertedSignals, 1);
  assert.equal(summary.missingGamesDiscovered, 0);
  assert.equal(summary.gamesInserted, 0);
  assert.equal(summary.scoresUpdated, 1);
  assert.ok((summary.retryAfterSeconds ?? 0) > 0);
});

void test('a rate-limited run is retried after its cooldown, a few times in a row', () => {
  const summary = (retryAfterSeconds: number | null): PopularityIngestSummary => ({
    enabled: true,
    fetchedTypes: 0,
    fetchedSignals: 0,
    upsertedSignals: 0,
    missingGamesDiscovered: 0,
    gamesInserted: 0,
    scoresUpdated: 0,
    retryAfterSeconds,
  });

  assert.equal(throttledRetryDelayMs(summary(null), 0), null);
  assert.equal(throttledRetryDelayMs(summary(60), 0), 61_000);
  assert.equal(throttledRetryDelayMs(summary(60), MAX_THROTTLED_RETRIES - 1), 61_000);
  assert.equal(throttledRetryDelayMs(summary(60), MAX_THROTTLED_RETRIES), null);
});
