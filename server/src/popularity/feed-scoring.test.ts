import assert from 'node:assert/strict';
import test from 'node:test';
import fastifyFactory from 'fastify';
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import { runMigrations } from '../db.js';
import { POPULARITY_FEED_SIGNALS, POPULARITY_TYPE, rebuildFeedScores } from './feed-scoring.js';
import { PopularityIngestService } from './ingest-service.js';
import { registerPopularityRoutes } from './routes.js';

const databaseUrl = (process.env.POPULARITY_FEED_TEST_DATABASE_URL ?? '').trim();
const realPostgres = { skip: databaseUrl.length === 0 };

const NOW = new Date('2026-12-01T12:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;

function daysAgo(days: number): Date {
  return new Date(NOW.getTime() - days * DAY_MS);
}

async function withSchema(callback: (client: PoolClient) => Promise<void>): Promise<void> {
  const schema = `popularity_scoring_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 8)}`;
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  const client = await pool.connect();
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}", public`);
    await runMigrations(client);
    await callback(client);
  } finally {
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    client.release();
    await pool.end();
  }
}

async function insertSignal(
  client: PoolClient,
  row: {
    gameId: string;
    type: number;
    value: number;
    fetchedAt?: Date;
    calculatedAt?: Date | null;
  }
): Promise<void> {
  await client.query(
    `INSERT INTO game_popularity (game_id, popularity_type, value, fetched_at, calculated_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      row.gameId,
      row.type,
      row.value,
      row.fetchedAt ?? NOW,
      row.calculatedAt === undefined ? (row.fetchedAt ?? NOW) : row.calculatedAt,
    ]
  );
}

async function insertGame(
  client: PoolClient,
  gameId: string,
  payload: Record<string, unknown>,
  platformId = 6
): Promise<void> {
  await client.query(
    `INSERT INTO games (igdb_game_id, platform_igdb_id, payload) VALUES ($1, $2, $3::jsonb)`,
    [gameId, platformId, JSON.stringify(payload)]
  );
}

async function readScores(client: PoolClient, feed: string): Promise<Map<string, number>> {
  const result = await client.query<{ game_id: string; score: number }>(
    `SELECT game_id, score FROM game_popularity_feed_scores
     WHERE feed = $1 ORDER BY score DESC, game_id ASC`,
    [feed]
  );
  return new Map(result.rows.map((row) => [row.game_id, row.score]));
}

void test('no feed counts negative or cumulative review totals as popularity', () => {
  const signals = Object.values(POPULARITY_FEED_SIGNALS).flat();
  for (const reviewType of [6, 7, 8]) {
    assert.ok(!signals.includes(reviewType));
  }
});

void test('rebuildFeedScores sends every feed signal and reports the written rows', async () => {
  const calls: unknown[][] = [];
  const queryable = {
    query<T extends QueryResultRow = QueryResultRow>(
      _text: string,
      values: unknown[] = []
    ): Promise<QueryResult<T>> {
      calls.push(values);
      return Promise.resolve({ command: '', rowCount: 7, oid: 0, fields: [], rows: [] });
    },
  };

  assert.equal(await rebuildFeedScores(queryable, NOW), 7);

  const [feeds, signals, now] = calls[0] ?? [];
  assert.deepEqual(new Set(feeds as string[]), new Set(['trending', 'upcoming', 'recent']));
  assert.equal((signals as number[]).length, (feeds as string[]).length);
  assert.equal(now, NOW.toISOString());
});

void test('real postgres: compares games within a type, not raw values', realPostgres, async () => {
  await withSchema(async (client) => {
    // Type 5 values are far larger than type 3's, but both leaders are equal.
    await insertSignal(client, { gameId: 'a', type: POPULARITY_TYPE.steamPeakPlayers, value: 0.9 });
    await insertSignal(client, { gameId: 'x', type: POPULARITY_TYPE.steamPeakPlayers, value: 0.1 });
    await insertSignal(client, { gameId: 'b', type: POPULARITY_TYPE.playing, value: 0.0009 });
    await insertSignal(client, { gameId: 'y', type: POPULARITY_TYPE.playing, value: 0.0001 });
    await insertSignal(client, { gameId: 'zero', type: POPULARITY_TYPE.playing, value: 0 });

    await rebuildFeedScores(client, NOW);

    const scores = await readScores(client, 'trending');
    assert.ok(Math.abs((scores.get('a') ?? 0) - 50) < 1e-9);
    assert.ok(Math.abs((scores.get('a') ?? 0) - (scores.get('b') ?? 0)) < 1e-9);
    const second = (100 * (1 - Math.log(2) / Math.log(501))) / 2;
    assert.ok(Math.abs((scores.get('x') ?? 0) - second) < 1e-9);
    assert.ok(Math.abs((scores.get('y') ?? 0) - second) < 1e-9);
    assert.ok(!scores.has('zero'));
  });
});

void test('real postgres: equal values share a rank', realPostgres, async () => {
  await withSchema(async (client) => {
    for (const [gameId, value] of Object.entries({ a: 0.5, b: 0.5, c: 0.1 })) {
      await insertSignal(client, { gameId, type: POPULARITY_TYPE.playing, value });
    }

    await rebuildFeedScores(client, NOW);

    const scores = await readScores(client, 'trending');
    const third = (100 * (1 - Math.log(3) / Math.log(501))) / 2;
    assert.equal(scores.get('a'), 50);
    assert.equal(scores.get('b'), 50);
    assert.ok(Math.abs((scores.get('c') ?? 0) - third) < 1e-9);
  });
});

void test('real postgres: scores a game on its best two signals', realPostgres, async () => {
  await withSchema(async (client) => {
    const { steamPeakPlayers, playing, visits, twitchHoursWatched } = POPULARITY_TYPE;
    for (const type of [steamPeakPlayers, playing, visits, twitchHoursWatched]) {
      await insertSignal(client, { gameId: 'everywhere', type, value: 0.5 });
      await insertSignal(client, { gameId: `last-${String(type)}`, type, value: 0.001 });
    }
    for (const type of [playing, visits]) {
      await insertSignal(client, { gameId: 'console-only', type, value: 0.5 });
    }
    await insertSignal(client, { gameId: 'one-list', type: visits, value: 0.5 });
    for (const [type, value] of [
      [playing, 0.5],
      [visits, 0.5],
      [twitchHoursWatched, 0.002],
    ] as const) {
      await insertSignal(client, { gameId: 'one-weak', type, value });
    }

    await rebuildFeedScores(client, NOW);

    const scores = await readScores(client, 'trending');
    assert.ok(Math.abs((scores.get('everywhere') ?? 0) - 100) < 1e-9);
    assert.ok(Math.abs((scores.get('console-only') ?? 0) - 100) < 1e-9);
    assert.ok(Math.abs((scores.get('one-list') ?? 0) - 50) < 1e-9);
    assert.ok(Math.abs((scores.get('one-weak') ?? 0) - 100) < 1e-9);
  });
});

void test('real postgres: drops games missing from the latest fetch', realPostgres, async () => {
  await withSchema(async (client) => {
    await insertSignal(client, { gameId: 'now', type: POPULARITY_TYPE.playing, value: 0.001 });
    await insertSignal(client, {
      gameId: 'gone',
      type: POPULARITY_TYPE.playing,
      value: 1,
      fetchedAt: daysAgo(0.25),
    });
    await client.query(
      `INSERT INTO game_popularity_feed_scores (feed, game_id, score, signal_count, computed_at)
       VALUES ('trending', 'gone', 99, 1, $1), ('upcoming', 'kept', 50, 1, $1)`,
      [daysAgo(1)]
    );

    await rebuildFeedScores(client, NOW);

    assert.deepEqual([...(await readScores(client, 'trending')).keys()], ['now']);
    // Nothing to rank for this feed, so it keeps its last scores.
    assert.deepEqual([...(await readScores(client, 'upcoming')).keys()], ['kept']);
  });
});

void test(
  'real postgres: keeps a type that was throttled this run, drops one IGDB stopped updating',
  realPostgres,
  async () => {
    await withSchema(async (client) => {
      await insertSignal(client, {
        gameId: 'throttled',
        type: POPULARITY_TYPE.playing,
        value: 1,
        fetchedAt: daysAgo(0.25),
        calculatedAt: daysAgo(1),
      });
      await insertSignal(client, {
        gameId: 'slow',
        type: POPULARITY_TYPE.steamPeakPlayers,
        value: 1,
        calculatedAt: daysAgo(6),
      });
      await insertSignal(client, {
        gameId: 'abandoned',
        type: POPULARITY_TYPE.visits,
        value: 1,
        calculatedAt: daysAgo(15),
      });

      await rebuildFeedScores(client, NOW);

      const scores = await readScores(client, 'trending');
      assert.deepEqual([...scores.keys()], ['slow', 'throttled']);
    });
  }
);

void test('real postgres: hypes count only for unreleased games', realPostgres, async () => {
  await withSchema(async (client) => {
    const future = Math.trunc(NOW.getTime() / 1000) + 86_400;
    const past = Math.trunc(NOW.getTime() / 1000) - 86_400;
    await insertGame(client, 'soon', { hypes: 50, first_release_date: future });
    await insertGame(client, 'soon', { hypes: 50, first_release_date: future }, 48);
    await insertGame(client, 'undated', { hypes: 40 });
    await insertGame(client, 'out', { hypes: 900, first_release_date: past });
    await insertGame(client, 'bad', { hypes: 'lots', first_release_date: 'TBD' });
    // Released, by the app's date fields or by any one of its rows.
    await insertGame(client, 'out-camel', { hypes: 900, firstReleaseDate: past });
    await insertGame(client, 'out-iso', { hypes: 900, releaseDate: '2026-11-01' });
    await insertGame(client, 'out-mixed', { hypes: 900, first_release_date: past });
    await insertGame(client, 'out-mixed', { hypes: 900 }, 48);
    await insertGame(client, 'out-port-later', { hypes: 900, first_release_date: past });
    await insertGame(client, 'out-port-later', { hypes: 900, first_release_date: future }, 48);
    for (const gameId of [
      'soon',
      'undated',
      'out',
      'bad',
      'out-camel',
      'out-iso',
      'out-mixed',
      'out-port-later',
    ]) {
      await insertSignal(client, { gameId, type: POPULARITY_TYPE.visits, value: 0.1 });
    }

    await rebuildFeedScores(client, NOW);

    const scores = await readScores(client, 'upcoming');
    assert.deepEqual([...scores.keys()], ['soon', 'undated']);
    assert.ok(Math.abs((scores.get('soon') ?? 0) - 50) < 1e-9);
  });
});

void test(
  'real postgres: hypes order Upcoming but are not one of its lists',
  realPostgres,
  async () => {
    await withSchema(async (client) => {
      const { wantToPlay, steamMostWishlisted } = POPULARITY_TYPE;
      const future = Math.trunc(NOW.getTime() / 1000) + 86_400;
      const lists: Array<[string, number[]]> = [
        ['one-list', [wantToPlay]],
        ['two-lists', [wantToPlay, steamMostWishlisted]],
      ];
      for (const [gameId, types] of lists) {
        await insertGame(client, gameId, { hypes: 1, first_release_date: future });
        for (const type of types) {
          await insertSignal(client, { gameId, type, value: 0.5 });
        }
      }

      await rebuildFeedScores(client, NOW);

      const counts = await client.query<{ game_id: string; signal_count: number }>(
        `SELECT game_id, signal_count FROM game_popularity_feed_scores
       WHERE feed = 'upcoming' ORDER BY game_id`
      );
      assert.deepEqual(
        counts.rows.map((row) => [row.game_id, row.signal_count]),
        [
          ['one-list', 1],
          ['two-lists', 2],
        ]
      );
    });
  }
);

void test(
  'real postgres: ignores signals stored before IGDB calculation times',
  realPostgres,
  async () => {
    await withSchema(async (client) => {
      const { playing, visits } = POPULARITY_TYPE;
      // Old rows were stamped per 500-row batch, so the latest stamp held only a
      // type's tail: the game ranked last would have led the list.
      await insertSignal(client, {
        gameId: 'leader',
        type: playing,
        value: 0.9,
        fetchedAt: daysAgo(1),
        calculatedAt: null,
      });
      await insertSignal(client, { gameId: 'tail', type: playing, value: 0.1, calculatedAt: null });
      // Once a type is fetched again, its old rows no longer count.
      await insertSignal(client, {
        gameId: 'dropped',
        type: visits,
        value: 0.9,
        fetchedAt: daysAgo(1),
        calculatedAt: null,
      });
      await insertSignal(client, { gameId: 'current', type: visits, value: 0.1 });

      await rebuildFeedScores(client, NOW);

      const scores = await readScores(client, 'trending');
      assert.deepEqual([...scores.keys()], ['current']);
      assert.equal(scores.get('current'), 50);
    });
  }
);

void test('real postgres: feeds show the right kinds of games', realPostgres, async () => {
  await withSchema(async (client) => {
    const { playing, visits, steamMostWishlisted } = POPULARITY_TYPE;
    const known = { totalRatingCount: 20 };
    const games: Array<[string, Record<string, unknown>, number[]]> = [
      ['rated', known, [playing]],
      ['hyped', { hypes: 10 }, [playing]],
      ['unknown-two-lists', { totalRatingCount: 1 }, [playing, visits]],
      ['unknown-one-list', { totalRatingCount: 19, hypes: 9 }, [playing]],
      // A list that isn't part of this feed doesn't back a game up.
      ['unknown-other-list', {}, [playing, steamMostWishlisted]],
      ['remake', { ...known, gameType: 'remake', parent_game: '7' }, [playing]],
      ['remaster', { ...known, gameType: 'remaster', parentGame: '7' }, [playing]],
      ['remake-edition', { ...known, gameType: 'remake', version_parent: '7' }, [playing]],
      ['main-with-parent', { ...known, gameType: 'main_game', parent_game: '7' }, [playing]],
      ['edition', { ...known, version_parent: '7' }, [playing, visits]],
      ['port', { ...known, gameType: 'port' }, [playing, visits]],
      ['dlc', { ...known, gameType: 'dlc' }, [playing, visits]],
      ['expansion', { ...known, gameType: 'expansion' }, [playing, visits]],
      ['bundle', { ...known, gameType: 'bundle' }, [playing, visits]],
    ];
    for (const [gameId, payload, types] of games) {
      await insertGame(client, gameId, {
        title: gameId,
        platformOptions: [{ id: 6, name: 'PC' }],
        ...payload,
      });
      for (const type of types) {
        await insertSignal(client, { gameId, type, value: 0.5 });
      }
    }
    await rebuildFeedScores(client, NOW);

    const app = fastifyFactory({ logger: false });
    await registerPopularityRoutes(app, { query: client.query.bind(client) } as unknown as Pool, {
      rowLimit: 50,
    });
    const response = await app.inject({ method: 'GET', url: '/v1/games/trending?limit=50' });
    await app.close();

    const items = (JSON.parse(response.body) as { items: Array<{ id: string }> }).items;
    assert.deepEqual(
      new Set(items.map((item) => item.id)),
      new Set(['rated', 'hyped', 'unknown-two-lists', 'remake', 'remaster'])
    );
  });
});

void test('real postgres: an ingest run fills the feeds and history', realPostgres, async () => {
  await withSchema(async (client) => {
    const pool = {
      connect: () =>
        Promise.resolve({ query: client.query.bind(client), release: () => undefined }),
      query: client.query.bind(client),
    } as unknown as Pool;
    const nowSec = Math.trunc(Date.now() / 1000);
    const calculatedAt = nowSec - 2 * 86_400;
    let playing: Array<Record<string, unknown>> = [
      { game_id: 1, popularity_type: 3, value: 0.002, calculated_at: calculatedAt },
      // Without a calculation time, the value counts as of this fetch.
      { game_id: 2, popularity_type: 3, value: 0.001 },
      // IGDB still serves values it stopped recalculating long ago.
      { game_id: 3, popularity_type: 3, value: 0.0005, calculated_at: nowSec - 100 * 86_400 },
    ];
    const game = (id: number, releaseDate: number): Record<string, unknown> => ({
      id,
      name: `Game ${String(id)}`,
      total_rating_count: 100,
      first_release_date: releaseDate,
      game_type: { type: 'Main Game' },
      platforms: [{ id: 6, name: 'PC' }],
    });
    const json = (body: unknown): Promise<Response> =>
      Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    const fetchMock: typeof fetch = (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/oauth2/token')) {
        return json({ access_token: 'token', expires_in: 3600 });
      }
      if (url.endsWith('/popularity_primitives')) {
        return json(playing);
      }
      if (url.endsWith('/games')) {
        return json([game(1, nowSec - 400 * 86_400), game(2, nowSec - 10 * 86_400)]);
      }
      return json([]);
    };
    const service = new PopularityIngestService(
      pool,
      {
        enabled: true,
        signalLimit: 500,
        sourceTypeIds: [POPULARITY_TYPE.playing],
        twitchClientId: 'id',
        twitchClientSecret: 'secret',
        requestTimeoutMs: 5_000,
        maxRequestsPerSecond: 10_000,
      },
      fetchMock
    );
    const app = fastifyFactory({ logger: false });
    await registerPopularityRoutes(app, pool, { rowLimit: 50 });
    const feedIds = async (feed: string): Promise<string[]> => {
      const response = await app.inject({ method: 'GET', url: `/v1/games/${feed}` });
      assert.equal(response.statusCode, 200);
      return (JSON.parse(response.body) as { items: Array<{ id: string }> }).items.map(
        (item) => item.id
      );
    };
    const history = async (): Promise<string[]> =>
      (
        await client.query<{ row: string }>(
          `SELECT concat_ws('|', game_id, captured_on, value) AS row
           FROM game_popularity_history ORDER BY 1`
        )
      ).rows.map((row) => row.row);

    await client.query(
      `INSERT INTO game_popularity_history (popularity_type, game_id, captured_on, value)
       VALUES (3, 'expired', CURRENT_DATE - 100, 1)`
    );
    await service.runOnce();

    assert.deepEqual(await feedIds('trending'), ['1', '2']);
    assert.deepEqual(await feedIds('recent'), ['2']);
    assert.deepEqual(await feedIds('upcoming'), []);
    const capturedOn = new Date(calculatedAt * 1000).toISOString().slice(0, 10);
    const today = new Date().toISOString().slice(0, 10);
    const expectedHistory = [`1|${capturedOn}|0.002`, `2|${today}|0.001`];
    assert.deepEqual(await history(), expectedHistory);

    // Fetching values IGDB hasn't recalculated adds no history point, and
    // values too old to keep aren't written only to be pruned in the same run.
    await new Promise((resolve) => setTimeout(resolve, 5));
    // Unflushed counts from earlier transactions also show here, so compare.
    const deletedRows = async (): Promise<number> =>
      Number(
        (
          await client.query<{ n_tup_del: string }>(
            `SELECT n_tup_del FROM pg_stat_xact_user_tables
             WHERE schemaname = current_schema() AND relname = 'game_popularity_history'`
          )
        ).rows[0]?.n_tup_del
      );
    await client.query('BEGIN');
    const deletedBefore = await deletedRows();
    await service.runOnce();
    const deletedByRun = (await deletedRows()) - deletedBefore;
    await client.query('COMMIT');
    assert.equal(deletedByRun, 0);
    assert.deepEqual(await history(), expectedHistory);

    playing = playing.slice(1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await service.runOnce();
    assert.deepEqual(await feedIds('trending'), ['2']);

    await app.close();
  });
});

void test(
  'real postgres: a refresh clears IGDB fields it no longer has, except on owned rows',
  realPostgres,
  async () => {
    await withSchema(async (client) => {
      const pool = {
        connect: () =>
          Promise.resolve({ query: client.query.bind(client), release: () => undefined }),
        query: client.query.bind(client),
      } as unknown as Pool;
      const nowSec = Math.trunc(Date.now() / 1000);
      const stale = {
        title: 'Old Title',
        releaseDate: '2026-01-01T00:00:00.000Z',
        releaseYear: 2026,
        first_release_date: 1_767_225_600,
        firstReleaseDate: 1_767_225_600,
        hypes: 50,
        parent_game: '7',
        parentGame: '7',
        version_parent: '8',
        versionParent: '8',
      };
      const rows: Array<[number, Record<string, unknown>]> = [
        [6, {}],
        [48, { listType: 'discovery' }],
        [130, { listType: 'collection' }],
        [167, { listType: 'wishlist' }],
      ];
      for (const [platformId, extra] of rows) {
        await insertGame(client, '1', { ...stale, ...extra }, platformId);
      }
      await insertGame(client, '2', { releaseDate: '1963-01-01T00:00:00.000Z', releaseYear: 1963 });
      const json = (body: unknown): Promise<Response> =>
        Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
      const fetchMock: typeof fetch = (input) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('/oauth2/token')) {
          return json({ access_token: 'token', expires_in: 3600 });
        }
        if (url.endsWith('/popularity_primitives')) {
          return json([
            { game_id: 1, popularity_type: 3, value: 0.002, calculated_at: nowSec },
            { game_id: 2, popularity_type: 3, value: 0.001, calculated_at: nowSec },
          ]);
        }
        if (url.endsWith('/games')) {
          // Game 1 is delayed to TBA, with its parent links removed. Game 2's
          // date is before 1970: present, though it can't be parsed.
          return json([
            {
              id: 1,
              name: 'New Title',
              game_type: { type: 'Main Game' },
              platforms: rows.map(([id]) => ({ id, name: `Platform ${String(id)}` })),
            },
            {
              id: 2,
              name: 'Spacewar',
              first_release_date: -220_924_800,
              game_type: { type: 'Main Game' },
              platforms: [{ id: 6, name: 'Platform 6' }],
            },
          ]);
        }
        return json([]);
      };
      const service = new PopularityIngestService(
        pool,
        {
          enabled: true,
          signalLimit: 500,
          sourceTypeIds: [POPULARITY_TYPE.playing],
          twitchClientId: 'id',
          twitchClientSecret: 'secret',
          requestTimeoutMs: 5_000,
          maxRequestsPerSecond: 10_000,
        },
        fetchMock
      );

      await service.runOnce();

      const stored = await client.query<{
        platform_igdb_id: number;
        payload: Record<string, unknown>;
      }>(`SELECT platform_igdb_id, payload FROM games WHERE igdb_game_id = '1' ORDER BY 1`);
      const igdbFields = Object.keys(stale).filter((key) => key !== 'title');
      for (const row of stored.rows) {
        const owned = row.platform_igdb_id >= 130;
        assert.equal(row.payload['title'], 'New Title');
        for (const field of igdbFields) {
          assert.equal(
            field in row.payload,
            owned,
            `${field} on platform ${String(row.platform_igdb_id)}`
          );
        }
      }
      assert.equal(stored.rows[1]?.payload['listType'], 'discovery');

      const old = await client.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM games WHERE igdb_game_id = '2'`
      );
      assert.equal(old.rows[0]?.payload['title'], 'Spacewar');
      assert.equal(old.rows[0]?.payload['releaseDate'], '1963-01-01T00:00:00.000Z');
      assert.equal(old.rows[0]?.payload['releaseYear'], 1963);
    });
  }
);

void test('real postgres: migrations drop the old per-game score', realPostgres, async () => {
  await withSchema(async (client) => {
    // As left by an earlier release.
    await client.query(`ALTER TABLE games ADD COLUMN popularity_score NUMERIC`);
    await client.query(`CREATE INDEX games_popularity_score_idx ON games (popularity_score)`);
    await client.query(
      `CREATE INDEX games_first_release_date_popularity_idx ON games (igdb_game_id)
       WHERE popularity_score IS NOT NULL`
    );

    await runMigrations(client);

    const leftovers = await client.query(
      `SELECT 1 FROM pg_attribute
       WHERE attrelid = 'games'::regclass AND attname = 'popularity_score' AND NOT attisdropped
       UNION ALL
       SELECT 1 FROM pg_indexes
       WHERE schemaname = current_schema()
         AND indexname IN ('games_popularity_score_idx', 'games_first_release_date_popularity_idx')`
    );
    assert.equal(leftovers.rowCount, 0);
  });
});
