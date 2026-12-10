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
  restored = 0;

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
    if (sql.includes('UPDATE launchbox_matches')) {
      return Promise.resolve({ rows: [], rowCount: this.restored });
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

class ReadPool {
  readonly calls: Array<{ sql: string; params: unknown[] }> = [];
  entryActive = true;
  gameInCollection = true;

  query(sql: string, params: unknown[] = []) {
    this.calls.push({ sql, params });
    if (sql.includes('FROM launchbox_source_state')) {
      return Promise.resolve({ rows: [] });
    }
    if (sql.includes('e.launchbox_game_id = $1 AND e.removed_at IS NULL')) {
      const entry = {
        launchbox_game_id: 'lb-1',
        entry_title: 'Brain Lord',
        platform_name: 'Super Nintendo Entertainment System',
        platform_igdb_ids: [19],
        application_path: 'C:\\Games\\Brain Lord.sfc',
        path_kind: 'pc',
        file_exists: null,
        installation_state: null,
        source: null,
        hidden: false,
      };
      return Promise.resolve({ rows: this.entryActive ? [entry] : [] });
    }
    if (sql.includes('g.igdb_game_id = $1 AND g.platform_igdb_id = $2')) {
      const game = {
        igdb_game_id: '42',
        platform_igdb_id: 19,
        game_title: 'Brain Lord',
        custom_title: null,
        game_platform: 'Super Nintendo Entertainment System',
        effective_platform_igdb_id: 19,
      };
      return Promise.resolve({ rows: this.gameInCollection ? [game] : [] });
    }
    return Promise.resolve({ rows: [] });
  }
}

void test('launchbox read routes reject unauthorized requests', async () => {
  await withApp(new ReadPool() as unknown as FakePool, async (app) => {
    for (const url of [
      '/v1/admin/launchbox/status',
      '/v1/admin/launchbox/suggestions',
      '/v1/admin/launchbox/file-missing',
      '/v1/admin/launchbox/unmatched-entries',
      '/v1/admin/launchbox/entries/lb-1/candidates',
      '/v1/admin/launchbox/games/42/19/candidates',
    ]) {
      const response = await app.inject({ method: 'GET', url });
      assert.equal(response.statusCode, 401, url);
    }
  });
});

void test('GET status reports null before the first scan', async () => {
  await withApp(new ReadPool() as unknown as FakePool, async (app) => {
    const response = await app.inject({
      method: 'GET',
      url: '/v1/admin/launchbox/status',
      headers: AUTH,
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { status: null });
  });
});

void test('GET lists parse the limit, excluded platforms and search', async () => {
  const pool = new ReadPool();
  await withApp(pool as unknown as FakePool, async (app) => {
    const suggestions = await app.inject({
      method: 'GET',
      url: '/v1/admin/launchbox/suggestions?limit=9999&excludePlatformIds=46,abc,46,0,%207',
      headers: AUTH,
    });
    assert.deepEqual(suggestions.json(), { total: 0, items: [] });
    assert.deepEqual(pool.calls.at(-1)?.params, [500, [46, 7]]);

    await app.inject({
      method: 'GET',
      url: '/v1/admin/launchbox/file-missing?limit=-3',
      headers: AUTH,
    });
    assert.deepEqual(pool.calls.at(-1)?.params, [200, []]);

    await app.inject({
      method: 'GET',
      url: '/v1/admin/launchbox/unmatched-entries?limit=25&search=%20zelda%20',
      headers: AUTH,
    });
    assert.deepEqual(pool.calls.at(-1)?.params, [25, [], '%zelda%']);
  });
});

void test('GET candidates lists games for an active entry and 404s otherwise', async () => {
  const pool = new ReadPool();
  await withApp(pool as unknown as FakePool, async (app) => {
    const found = await app.inject({
      method: 'GET',
      url: '/v1/admin/launchbox/entries/lb-1/candidates?search=brain&limit=5',
      headers: AUTH,
    });
    assert.equal(found.statusCode, 200);
    const body = found.json<{ entry: { id: string; fileName: string }; items: unknown[] }>();
    assert.equal(body.entry.id, 'lb-1');
    assert.equal(body.entry.fileName, 'Brain Lord.sfc');
    assert.deepEqual(body.items, []);

    pool.entryActive = false;
    const missing = await app.inject({
      method: 'GET',
      url: '/v1/admin/launchbox/entries/gone/candidates',
      headers: AUTH,
    });
    assert.equal(missing.statusCode, 404);

    const blank = await app.inject({
      method: 'GET',
      url: '/v1/admin/launchbox/entries/%20/candidates',
      headers: AUTH,
    });
    assert.equal(blank.statusCode, 404);
  });
});

void test('GET game candidates lists entries for a Collection game and 404s otherwise', async () => {
  const pool = new ReadPool();
  await withApp(pool as unknown as FakePool, async (app) => {
    const found = await app.inject({
      method: 'GET',
      url: '/v1/admin/launchbox/games/42/19/candidates?search=brain&limit=5',
      headers: AUTH,
    });
    assert.equal(found.statusCode, 200);
    const body = found.json<{ game: { igdbGameId: string; title: string }; items: unknown[] }>();
    assert.deepEqual(body.game, {
      igdbGameId: '42',
      platformIgdbId: 19,
      title: 'Brain Lord',
      platform: 'Super Nintendo Entertainment System',
    });
    assert.deepEqual(body.items, []);
    const entryQuery = pool.calls.at(-1);
    assert.deepEqual(entryQuery?.params.slice(1), ['42', 19, '%brain%']);

    for (const url of [
      '/v1/admin/launchbox/games/abc/19/candidates',
      '/v1/admin/launchbox/games/42/0/candidates',
      '/v1/admin/launchbox/games/42/x/candidates',
    ]) {
      const bad = await app.inject({ method: 'GET', url, headers: AUTH });
      assert.equal(bad.statusCode, 404, url);
    }

    pool.gameInCollection = false;
    const missing = await app.inject({
      method: 'GET',
      url: '/v1/admin/launchbox/games/42/19/candidates',
      headers: AUTH,
    });
    assert.equal(missing.statusCode, 404);
  });
});
