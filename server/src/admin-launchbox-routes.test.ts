import assert from 'node:assert/strict';
import test from 'node:test';
import fastifyFactory, { type FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { registerAdminLaunchboxRoutes } from './admin-launchbox-routes.js';
import { config } from './config.js';

class FakePool {
  readonly queries: string[] = [];
  entry: Record<string, unknown> | null = {
    title: 'Fallout 3: Game of the Year Edition',
    platform_name: 'Windows',
    platform_igdb_ids: [6],
  };
  deleted = 1;

  query(sql: string) {
    this.queries.push(sql);
    if (sql.includes('sourceCopies')) {
      return Promise.resolve({ rows: [], rowCount: 0 });
    }
    if (sql.includes('FROM games')) {
      const game = { title: 'Fallout 3', list_type: 'collection', custom_platform_igdb_id: null };
      return Promise.resolve({ rows: [game], rowCount: 1 });
    }
    if (sql.includes('FROM launchbox_entries')) {
      return Promise.resolve({ rows: this.entry ? [this.entry] : [], rowCount: 1 });
    }
    if (sql.includes('DELETE FROM launchbox_matches')) {
      return Promise.resolve({ rows: [], rowCount: this.deleted });
    }
    return Promise.resolve({ rows: [], rowCount: 1 });
  }

  connect() {
    return Promise.resolve({ query: (sql: string) => this.query(sql), release: () => undefined });
  }
}

const PAIR = { igdbGameId: '15', platformIgdbId: 6, launchboxGameId: 'fo3goty' };

async function withApp(
  pool: FakePool,
  run: (app: FastifyInstance) => Promise<void>
): Promise<void> {
  const app = fastifyFactory({ logger: false });
  const original = {
    requireAuth: config.requireAuth,
    apiToken: config.apiToken,
    clientWriteTokens: config.clientWriteTokens,
  };
  config.requireAuth = true;
  config.apiToken = 'test-admin-token';
  config.clientWriteTokens = ['device-token-1'];
  try {
    registerAdminLaunchboxRoutes(app, pool as unknown as Pool);
    await run(app);
  } finally {
    Object.assign(config, original);
    await app.close();
  }
}

const AUTH = { authorization: 'Bearer test-admin-token' };

void test('launchbox match routes reject unauthorized requests', async () => {
  await withApp(new FakePool(), async (app) => {
    for (const method of ['POST', 'DELETE'] as const) {
      const response = await app.inject({
        method,
        url: '/v1/admin/launchbox/matches',
        payload: { ...PAIR, decision: 'rejected' },
      });
      assert.equal(response.statusCode, 401);
    }
  });
});

void test('POST records a decision and names what it was recorded against', async () => {
  const pool = new FakePool();
  await withApp(pool, async (app) => {
    const response = await app.inject({
      method: 'POST',
      url: '/v1/admin/launchbox/matches',
      headers: AUTH,
      payload: { ...PAIR, decision: 'rejected' },
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), {
      ok: true,
      decision: 'rejected',
      gameTitle: 'Fallout 3',
      entryTitle: 'Fallout 3: Game of the Year Edition',
      entryPlatformName: 'Windows',
    });
    assert.ok(pool.queries.some((sql) => sql.includes('INSERT INTO launchbox_matches')));
    assert.ok(pool.queries.some((sql) => sql.includes('sourceCopies')));
  });
});

void test('POST validates the body and reports refused pairs as 400', async () => {
  const pool = new FakePool();
  await withApp(pool, async (app) => {
    const bad = [
      { ...PAIR, decision: 'maybe' },
      { ...PAIR, decision: 'rejected', igdbGameId: 'abc' },
      { ...PAIR, decision: 'rejected', platformIgdbId: '6' },
      { ...PAIR, decision: 'rejected', platformIgdbId: 0 },
      { ...PAIR, decision: 'rejected', launchboxGameId: ' ' },
    ];
    for (const payload of bad) {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/admin/launchbox/matches',
        headers: AUTH,
        payload,
      });
      assert.equal(response.statusCode, 400, JSON.stringify(payload));
    }

    pool.entry = null;
    const refused = await app.inject({
      method: 'POST',
      url: '/v1/admin/launchbox/matches',
      headers: AUTH,
      payload: { ...PAIR, decision: 'confirmed' },
    });
    assert.equal(refused.statusCode, 400);
    assert.match(refused.json<{ error: string }>().error, /No LaunchBox entry fo3goty/);
  });
});

void test('DELETE removes a decision and reports whether there was one', async () => {
  const pool = new FakePool();
  await withApp(pool, async (app) => {
    const cleared = await app.inject({
      method: 'DELETE',
      url: '/v1/admin/launchbox/matches',
      headers: AUTH,
      payload: PAIR,
    });
    assert.deepEqual(cleared.json(), { ok: true, cleared: true });

    pool.deleted = 0;
    const none = await app.inject({
      method: 'DELETE',
      url: '/v1/admin/launchbox/matches',
      headers: AUTH,
      payload: PAIR,
    });
    assert.deepEqual(none.json(), { ok: true, cleared: false });

    const bad = await app.inject({
      method: 'DELETE',
      url: '/v1/admin/launchbox/matches',
      headers: AUTH,
      payload: { igdbGameId: '15' },
    });
    assert.equal(bad.statusCode, 400);
  });
});
