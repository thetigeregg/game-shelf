import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import type { Pool } from 'pg';
import { registerIgdbSeriesCacheRoute } from './igdb-series-cache.js';

function toPrimitiveString(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  return '';
}

class SeriesPoolMock {
  private readonly rowsByKey = new Map<string, { response_json: unknown; updated_at: string }>();
  public writes: unknown[][] = [];

  constructor(
    private readonly options: { failReads?: boolean; failWrites?: boolean; now?: () => number } = {}
  ) {}

  query(sql: string, params: unknown[]): Promise<{ rows: unknown[] }> {
    const normalized = sql.replace(/\s+/g, ' ').trim().toLowerCase();

    if (normalized.startsWith('select response_json, updated_at from igdb_series_cache')) {
      if (this.options.failReads) {
        return Promise.reject(new Error('read_failed'));
      }
      const row = this.rowsByKey.get(toPrimitiveString(params[0]));
      return Promise.resolve({ rows: row ? [row] : [] });
    }

    if (normalized.startsWith('insert into igdb_series_cache')) {
      if (this.options.failWrites) {
        return Promise.reject(new Error('write_failed'));
      }
      this.writes.push(params);
      const nowMs = this.options.now ? this.options.now() : Date.now();
      this.rowsByKey.set(toPrimitiveString(params[0]), {
        response_json: JSON.parse(toPrimitiveString(params[2]) || 'null') as unknown,
        updated_at: new Date(nowMs).toISOString(),
      });
      return Promise.resolve({ rows: [] });
    }

    return Promise.reject(new Error(`Unsupported SQL in SeriesPoolMock: ${sql}`));
  }

  seed(key: string, payload: unknown, updatedAt: string): void {
    this.rowsByKey.set(key, { response_json: payload, updated_at: updatedAt });
  }

  getEntry(key: string): { response_json: unknown; updated_at: string } | undefined {
    return this.rowsByKey.get(key);
  }
}

function buildSeriesPayload(seriesId: number, name = 'Metal Gear', gameIds = ['375']): unknown {
  return {
    item: {
      igdbCollectionId: seriesId,
      name,
      games: gameIds.map((igdbGameId) => ({
        igdbGameId,
        title: `Game ${igdbGameId}`,
        platforms: [],
        releaseStatus: null,
      })),
    },
  };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

void test('series cache stores on miss and serves a fresh hit', async () => {
  const pool = new SeriesPoolMock();
  const app = Fastify();
  const fetched: number[] = [];

  await registerIgdbSeriesCacheRoute(app, pool as unknown as Pool, {
    fetchSeries: (seriesId) => {
      fetched.push(seriesId);
      return Promise.resolve(jsonResponse(buildSeriesPayload(seriesId)));
    },
  });

  const first = await app.inject({ method: 'GET', url: '/v1/series/12' });
  assert.equal(first.statusCode, 200);
  assert.equal(first.headers['x-gameshelf-igdb-cache'], 'MISS');
  assert.deepEqual(first.json(), buildSeriesPayload(12));
  assert.deepEqual(pool.writes[0]?.slice(0, 2), ['12', 12]);

  const second = await app.inject({ method: 'GET', url: '/v1/series/12' });
  assert.equal(second.statusCode, 200);
  assert.equal(second.headers['x-gameshelf-igdb-cache'], 'HIT_FRESH');
  assert.deepEqual(fetched, [12]);

  await app.close();
});

void test('series cache serves a stale entry and refreshes it once per cooldown', async () => {
  const nowMs = Date.UTC(2026, 11, 2, 12, 0, 0);
  const pool = new SeriesPoolMock({ now: () => nowMs });
  const app = Fastify();
  const tasks: Array<() => Promise<void>> = [];
  let fetchCalls = 0;

  pool.seed(
    '12',
    buildSeriesPayload(12, 'Metal Gear', ['375']),
    new Date(nowMs - 8 * 86400 * 1000).toISOString()
  );

  await registerIgdbSeriesCacheRoute(app, pool as unknown as Pool, {
    now: () => nowMs,
    scheduleBackgroundRefresh: (task) => {
      tasks.push(task);
    },
    fetchSeries: (seriesId) => {
      fetchCalls += 1;
      return Promise.resolve(
        jsonResponse(buildSeriesPayload(seriesId, 'Metal Gear', ['375', '380']))
      );
    },
  });

  const first = await app.inject({ method: 'GET', url: '/v1/series/12' });
  assert.equal(first.statusCode, 200);
  assert.equal(first.headers['x-gameshelf-igdb-cache'], 'HIT_STALE');
  assert.equal(first.headers['x-gameshelf-igdb-revalidate'], 'scheduled');
  assert.deepEqual(first.json(), buildSeriesPayload(12, 'Metal Gear', ['375']));

  const second = await app.inject({ method: 'GET', url: '/v1/series/12' });
  assert.equal(second.headers['x-gameshelf-igdb-revalidate'], 'skipped');
  assert.equal(tasks.length, 1);

  await tasks[0]?.();
  assert.equal(fetchCalls, 1);
  assert.deepEqual(
    pool.getEntry('12')?.response_json,
    buildSeriesPayload(12, 'Metal Gear', ['375', '380'])
  );

  // The refresh stored a new copy, so the next read is fresh.
  const third = await app.inject({ method: 'GET', url: '/v1/series/12' });
  assert.equal(third.headers['x-gameshelf-igdb-cache'], 'HIT_FRESH');

  await app.close();
});

void test('series cache refetches an entry older than the stale TTL', async () => {
  const nowMs = Date.UTC(2026, 11, 2, 12, 0, 0);
  const pool = new SeriesPoolMock({ now: () => nowMs });
  const app = Fastify();
  let fetchCalls = 0;

  pool.seed('12', buildSeriesPayload(12), new Date(nowMs - 120 * 86400 * 1000).toISOString());

  await registerIgdbSeriesCacheRoute(app, pool as unknown as Pool, {
    now: () => nowMs,
    fetchSeries: (seriesId) => {
      fetchCalls += 1;
      return Promise.resolve(
        jsonResponse(buildSeriesPayload(seriesId, 'Metal Gear', ['375', '380']))
      );
    },
  });

  const response = await app.inject({ method: 'GET', url: '/v1/series/12' });
  assert.equal(response.headers['x-gameshelf-igdb-cache'], 'MISS');
  assert.equal(fetchCalls, 1);

  await app.close();
});

void test('series cache refetches an entry cached before games carried platforms', async () => {
  const pool = new SeriesPoolMock();
  const app = Fastify();
  let fetchCalls = 0;

  pool.seed(
    '12',
    { item: { igdbCollectionId: 12, name: 'Metal Gear', games: [{ igdbGameId: '375' }] } },
    new Date().toISOString()
  );

  await registerIgdbSeriesCacheRoute(app, pool as unknown as Pool, {
    fetchSeries: (seriesId) => {
      fetchCalls += 1;
      return Promise.resolve(jsonResponse(buildSeriesPayload(seriesId)));
    },
  });

  const response = await app.inject({ method: 'GET', url: '/v1/series/12' });
  assert.equal(response.headers['x-gameshelf-igdb-cache'], 'MISS');
  assert.equal(fetchCalls, 1);
  assert.deepEqual(pool.getEntry('12')?.response_json, buildSeriesPayload(12));

  await app.close();
});

void test('series cache refetches an entry cached before games carried release status', async () => {
  const pool = new SeriesPoolMock();
  const app = Fastify();
  let fetchCalls = 0;

  pool.seed(
    '12',
    {
      item: {
        igdbCollectionId: 12,
        name: 'Metal Gear',
        games: [{ igdbGameId: '375', title: 'Game 375', platforms: [] }],
      },
    },
    new Date().toISOString()
  );

  await registerIgdbSeriesCacheRoute(app, pool as unknown as Pool, {
    fetchSeries: (seriesId) => {
      fetchCalls += 1;
      return Promise.resolve(jsonResponse(buildSeriesPayload(seriesId)));
    },
  });

  const response = await app.inject({ method: 'GET', url: '/v1/series/12' });
  assert.equal(response.headers['x-gameshelf-igdb-cache'], 'MISS');
  assert.equal(fetchCalls, 1);
  assert.deepEqual(pool.getEntry('12')?.response_json, buildSeriesPayload(12));

  await app.close();
});

void test('series cache ignores a cached entry for a different series id', async () => {
  const pool = new SeriesPoolMock();
  const app = Fastify();
  let fetchCalls = 0;

  pool.seed('12', buildSeriesPayload(99), new Date().toISOString());

  await registerIgdbSeriesCacheRoute(app, pool as unknown as Pool, {
    fetchSeries: (seriesId) => {
      fetchCalls += 1;
      return Promise.resolve(jsonResponse(buildSeriesPayload(seriesId)));
    },
  });

  const response = await app.inject({ method: 'GET', url: '/v1/series/12' });
  assert.equal(response.headers['x-gameshelf-igdb-cache'], 'MISS');
  assert.equal(fetchCalls, 1);
  assert.deepEqual(pool.getEntry('12')?.response_json, buildSeriesPayload(12));

  await app.close();
});

void test('series cache passes through worker errors without caching them', async () => {
  const pool = new SeriesPoolMock();
  const app = Fastify();

  await registerIgdbSeriesCacheRoute(app, pool as unknown as Pool, {
    fetchSeries: () => Promise.resolve(jsonResponse({ error: 'Series not found.' }, 404)),
  });

  const response = await app.inject({ method: 'GET', url: '/v1/series/424242' });
  assert.equal(response.statusCode, 404);
  assert.deepEqual(response.json(), { error: 'Series not found.' });
  assert.equal(pool.writes.length, 0);

  await app.close();
});

void test('series cache bypasses a failed cache read and still serves the series', async () => {
  const pool = new SeriesPoolMock({ failReads: true, failWrites: true });
  const app = Fastify();

  await registerIgdbSeriesCacheRoute(app, pool as unknown as Pool, {
    fetchSeries: (seriesId) => Promise.resolve(jsonResponse(buildSeriesPayload(seriesId))),
  });

  const response = await app.inject({ method: 'GET', url: '/v1/series/12' });
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['x-gameshelf-igdb-cache'], 'BYPASS');
  assert.deepEqual(response.json(), buildSeriesPayload(12));

  await app.close();
});

void test('series cache returns 404 for ids that are not positive integers', async () => {
  const pool = new SeriesPoolMock();
  const app = Fastify();
  let fetchCalls = 0;

  await registerIgdbSeriesCacheRoute(app, pool as unknown as Pool, {
    fetchSeries: () => {
      fetchCalls += 1;
      return Promise.resolve(jsonResponse({}));
    },
  });

  for (const url of ['/v1/series/0', '/v1/series/abc', '/v1/series/99999999999999999999']) {
    const response = await app.inject({ method: 'GET', url });
    assert.equal(response.statusCode, 404, url);
  }
  assert.equal(fetchCalls, 0);

  await app.close();
});

void test('series cache releases the cooldown when scheduling a refresh fails', async () => {
  const nowMs = Date.UTC(2026, 11, 2, 12, 0, 0);
  const pool = new SeriesPoolMock({ now: () => nowMs });
  const app = Fastify();
  let scheduleAttempts = 0;

  pool.seed('12', buildSeriesPayload(12), new Date(nowMs - 8 * 86400 * 1000).toISOString());

  await registerIgdbSeriesCacheRoute(app, pool as unknown as Pool, {
    now: () => nowMs,
    scheduleBackgroundRefresh: () => {
      scheduleAttempts += 1;
      throw new Error('schedule_failed');
    },
    fetchSeries: (seriesId) => Promise.resolve(jsonResponse(buildSeriesPayload(seriesId))),
  });

  const first = await app.inject({ method: 'GET', url: '/v1/series/12' });
  assert.equal(first.headers['x-gameshelf-igdb-revalidate'], 'skipped');
  const second = await app.inject({ method: 'GET', url: '/v1/series/12' });
  assert.equal(second.headers['x-gameshelf-igdb-revalidate'], 'skipped');
  assert.equal(scheduleAttempts, 2);

  await app.close();
});
