import assert from 'node:assert/strict';
import test from 'node:test';
import { Pool, type PoolClient } from 'pg';
import { runMigrations } from '../db.js';
import { RecommendationRepository } from './repository.js';

// Shares the CI Postgres service with the popularity feed tests.
const databaseUrl = (process.env.POPULARITY_FEED_TEST_DATABASE_URL ?? '').trim();
const realPostgres = { skip: databaseUrl.length === 0 };

async function withSchema(
  callback: (client: PoolClient, repository: RecommendationRepository) => Promise<void>
): Promise<void> {
  const schema = `discovery_pool_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  const client = await pool.connect();
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}", public`);
    await runMigrations(client);
    await callback(client, new RecommendationRepository(pool));
  } finally {
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    client.release();
    await pool.end();
  }
}

async function insertGame(
  client: PoolClient,
  igdbGameId: string,
  payload: Record<string, unknown>,
  platformIgdbId = 6
): Promise<void> {
  await client.query(
    'INSERT INTO games (igdb_game_id, platform_igdb_id, payload, updated_at) VALUES ($1, $2, $3::jsonb, NOW())',
    [igdbGameId, platformIgdbId, JSON.stringify(payload)]
  );
}

async function payloadOf(
  client: PoolClient,
  igdbGameId: string,
  platformIgdbId = 6
): Promise<Record<string, unknown> | null> {
  const result = await client.query<{ payload: Record<string, unknown> }>(
    'SELECT payload FROM games WHERE igdb_game_id = $1 AND platform_igdb_id = $2',
    [igdbGameId, platformIgdbId]
  );
  return result.rows[0]?.payload ?? null;
}

function discoveryRow(igdbGameId: string, source: string, title = `Game ${igdbGameId}`) {
  return {
    igdbGameId,
    platformIgdbId: 6,
    payload: {
      igdbGameId,
      title,
      listType: 'discovery',
      discoverySource: source,
      discoverySources: [source],
      discoverySourceScore: 1,
      status: null,
      rating: null,
    },
  };
}

const POPULARITY_FIELDS = {
  title: 'Popular Game',
  coverUrl: 'https://images.igdb.com/cover.jpg',
  first_release_date: 1_600_000_000,
  releaseDate: '2020-09-13T12:26:40.000Z',
  igdbRating: 88.5,
  total_rating_count: 1200,
  totalRatingCount: 1200,
  hypes: 40,
  follows: 900,
  gameType: 'main_game',
};

void test(
  'real postgres: discovery claims a popularity row and keeps what the feeds read',
  realPostgres,
  async () => {
    await withSchema(async (client, repository) => {
      await insertGame(client, '100', POPULARITY_FIELDS);

      await repository.upsertDiscoveryGames({
        client,
        rows: [discoveryRow('100', 'popular', 'Discovery Title')],
      });

      const payload = await payloadOf(client, '100');
      assert.ok(payload);
      assert.equal(payload['listType'], 'discovery');
      assert.deepEqual(payload['discoverySources'], ['popular']);
      assert.equal(payload['title'], 'Discovery Title');
      for (const [key, value] of Object.entries(POPULARITY_FIELDS)) {
        if (key !== 'title') {
          assert.deepEqual(payload[key], value, key);
        }
      }
    });
  }
);

void test(
  'real postgres: discovery never touches library or wishlist rows',
  realPostgres,
  async () => {
    await withSchema(async (client, repository) => {
      const owned = { listType: 'collection', title: 'Mine', rating: 4, status: 'completed' };
      const wished = { listType: 'wishlist', title: 'Wanted' };
      await insertGame(client, '200', owned);
      await insertGame(client, '201', wished);

      await repository.upsertDiscoveryGames({
        client,
        rows: [discoveryRow('200', 'popular'), discoveryRow('201', 'recent')],
      });

      assert.deepEqual(await payloadOf(client, '200'), owned);
      assert.deepEqual(await payloadOf(client, '201'), wished);
    });
  }
);

void test(
  'real postgres: a game in both feeds keeps both until each lets it go',
  realPostgres,
  async () => {
    await withSchema(async (client, repository) => {
      await repository.upsertDiscoveryGames({ client, rows: [discoveryRow('300', 'popular')] });
      await repository.upsertDiscoveryGames({ client, rows: [discoveryRow('300', 'recent')] });
      assert.deepEqual((await payloadOf(client, '300'))?.['discoverySources'], [
        'popular',
        'recent',
      ]);
      assert.equal(
        (await repository.getDiscoveryPoolLatestUpdatedAt({
          queryable: client,
          source: 'popular',
        })) !== null,
        true
      );

      // Recent drops it: popular still has it.
      await repository.pruneDiscoveryGamesBySource({ client, source: 'recent', keepKeys: [] });
      const afterRecent = await payloadOf(client, '300');
      assert.ok(afterRecent);
      assert.deepEqual(afterRecent['discoverySources'], ['popular']);
      assert.equal(afterRecent['discoverySource'], 'popular');

      // Popular drops it too, and no popularity feed tracks it: it is deleted.
      await repository.pruneDiscoveryGamesBySource({ client, source: 'popular', keepKeys: [] });
      assert.equal(await payloadOf(client, '300'), null);
    });
  }
);

void test(
  'real postgres: a pruned game the popularity feeds track goes back to being a popularity row',
  realPostgres,
  async () => {
    await withSchema(async (client, repository) => {
      await insertGame(client, '400', POPULARITY_FIELDS);
      await client.query(
        "INSERT INTO game_popularity (game_id, popularity_type, value, fetched_at) VALUES ('400', 1, 0.5, NOW())"
      );
      await repository.upsertDiscoveryGames({ client, rows: [discoveryRow('400', 'popular')] });

      await repository.pruneDiscoveryGamesBySource({ client, source: 'popular', keepKeys: [] });

      const payload = await payloadOf(client, '400');
      assert.ok(payload, 'the row must not be deleted');
      for (const key of [
        'listType',
        'discoverySource',
        'discoverySources',
        'discoverySourceScore',
      ]) {
        assert.equal(key in payload, false, key);
      }
      assert.equal(payload['hypes'], POPULARITY_FIELDS.hypes);
      assert.equal(payload['gameType'], POPULARITY_FIELDS.gameType);
    });
  }
);

void test(
  'real postgres: prune keeps rows it is told to keep and reads rows from before discoverySources',
  realPostgres,
  async () => {
    await withSchema(async (client, repository) => {
      // Written before this change: a single discoverySource, no list.
      await insertGame(client, '500', {
        listType: 'discovery',
        discoverySource: 'recent',
        title: 'Old',
      });
      await insertGame(client, '501', {
        listType: 'discovery',
        discoverySource: 'recent',
        title: 'Old too',
      });

      assert.equal(
        (await repository.getDiscoveryPoolLatestUpdatedAt({
          queryable: client,
          source: 'recent',
        })) !== null,
        true
      );
      await repository.pruneDiscoveryGamesBySource({
        client,
        source: 'recent',
        keepKeys: ['500::6'],
      });

      assert.ok(await payloadOf(client, '500'));
      assert.equal(await payloadOf(client, '501'), null);

      await repository.upsertDiscoveryGames({ client, rows: [discoveryRow('500', 'popular')] });
      assert.deepEqual((await payloadOf(client, '500'))?.['discoverySources'], [
        'popular',
        'recent',
      ]);
    });
  }
);

void test(
  'real postgres: a pool change queues one enrichment job that asks for a rebuild',
  realPostgres,
  async () => {
    await withSchema(async (client) => {
      // The job queue queries its pool directly; route that through this test's
      // connection, which holds the test schema (the pool has one connection).
      const repository = new RecommendationRepository({
        query: (text: string, values?: unknown[]) => client.query(text, values),
      } as never);
      const first = await repository.enqueueDiscoveryEnrichmentAfterPoolChange();
      const second = await repository.enqueueDiscoveryEnrichmentAfterPoolChange();
      // A scheduled run waiting in the queue must not absorb it.
      await client.query(
        `INSERT INTO background_jobs (job_type, dedupe_key, payload, status, priority, attempts, max_attempts, available_at, created_at, updated_at)
       VALUES ('discovery_enrichment_run', 'discovery-enrichment:run', '{}'::jsonb, 'pending', 95, 0, 3, NOW(), NOW(), NOW())`
      );

      assert.equal(first.deduped, false);
      assert.equal(second.deduped, true);
      assert.equal(second.jobId, first.jobId);
      const jobs = await client.query<{ dedupe_key: string; payload: Record<string, unknown> }>(
        "SELECT dedupe_key, payload FROM background_jobs WHERE job_type = 'discovery_enrichment_run' ORDER BY id"
      );
      assert.equal(jobs.rows.length, 2);
      assert.equal(jobs.rows[0]?.dedupe_key, 'discovery-enrichment:after-pool-change');
      assert.equal(jobs.rows[0]?.payload['rebuildDiscoveryAfter'], true);
    });
  }
);
