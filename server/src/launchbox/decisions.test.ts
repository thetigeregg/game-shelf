import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import {
  clearLaunchboxMatchDecision,
  LaunchboxDecisionError,
  setLaunchboxMatchDecision,
} from './decisions.js';

class FakePool {
  readonly queries: Array<{ sql: string; params: unknown[] }> = [];
  game: Record<string, unknown> | null = {
    title: 'Fallout 3',
    list_type: 'collection',
    custom_platform_igdb_id: null,
  };
  entry: Record<string, unknown> | null = {
    title: 'Fallout 3: Game of the Year Edition',
    platform_name: 'Windows',
    platform_igdb_ids: [6],
  };
  deleted = 1;
  released = 0;

  query(sql: string, params: unknown[] = []) {
    this.queries.push({ sql, params });
    if (sql.includes('sourceCopies')) {
      // The copies rewrite after a decision; no stored copies and no matches here.
      return Promise.resolve({ rows: [], rowCount: 0 });
    }
    if (sql.includes('FROM games')) {
      return Promise.resolve({ rows: this.game ? [this.game] : [], rowCount: this.game ? 1 : 0 });
    }
    if (sql.includes('FROM launchbox_entries')) {
      return Promise.resolve({
        rows: this.entry ? [this.entry] : [],
        rowCount: this.entry ? 1 : 0,
      });
    }
    if (sql.includes('DELETE FROM launchbox_matches')) {
      return Promise.resolve({ rows: [], rowCount: this.deleted });
    }
    return Promise.resolve({ rows: [], rowCount: 1 });
  }

  connect() {
    return Promise.resolve({
      query: (sql: string, params?: unknown[]) => this.query(sql, params),
      release: () => {
        this.released += 1;
      },
    });
  }

  ran(pattern: RegExp): boolean {
    return this.queries.some((query) => pattern.test(query.sql));
  }
}

const PAIR = { igdbGameId: '15', platformIgdbId: 6, launchboxGameId: 'fo3goty' };

void test('setLaunchboxMatchDecision upserts under the scan lock and keeps an automatic row tier', async () => {
  const pool = new FakePool();
  const target = await setLaunchboxMatchDecision(pool as unknown as Pool, PAIR, 'rejected');

  assert.deepEqual(target, {
    gameTitle: 'Fallout 3',
    entryTitle: 'Fallout 3: Game of the Year Edition',
    entryPlatformName: 'Windows',
  });
  const upsert = pool.queries.find((query) => query.sql.includes('INSERT INTO launchbox_matches'));
  assert.ok(upsert);
  assert.deepEqual(upsert.params, ['15', 6, 'fo3goty', 'rejected']);
  assert.match(upsert.sql, /DO UPDATE SET\s+state = EXCLUDED\.state,\s+matched_at/);
  assert.doesNotMatch(upsert.sql, /tier = EXCLUDED/);
  assert.ok(pool.ran(/pg_advisory_xact_lock/));
  assert.ok(pool.ran(/^COMMIT$/));
  assert.equal(pool.released, 1);
  assertCopiesRewrittenAfterCommit(pool);
});

function assertCopiesRewrittenAfterCommit(pool: FakePool): void {
  const commit = pool.queries.findIndex((query) => query.sql === 'COMMIT');
  const rewrite = pool.queries.findIndex((query) => query.sql.includes('sourceCopies'));
  assert.ok(commit >= 0 && rewrite > commit, 'copies are rewritten after the decision commits');
  assert.deepEqual(pool.queries[rewrite]?.params, ['15', 6]);
}

void test('setLaunchboxMatchDecision accepts an entry in the same platform group', async () => {
  const pool = new FakePool();
  pool.entry = { title: 'Super Mario World', platform_name: 'SNES', platform_igdb_ids: [19] };
  await setLaunchboxMatchDecision(
    pool as unknown as Pool,
    { ...PAIR, platformIgdbId: 58 }, // Super Famicom game, SNES entry
    'confirmed'
  );
  assert.ok(pool.ran(/INSERT INTO launchbox_matches/));
});

async function assertRefused(pool: FakePool, message: RegExp): Promise<void> {
  await assert.rejects(
    setLaunchboxMatchDecision(pool as unknown as Pool, PAIR, 'confirmed'),
    (error: unknown) => {
      assert.ok(error instanceof LaunchboxDecisionError);
      assert.match(error.message, message);
      return true;
    }
  );
  assert.equal(pool.ran(/INSERT INTO launchbox_matches/), false);
  assert.ok(pool.ran(/^ROLLBACK$/));
  assert.equal(pool.ran(/sourceCopies/), false);
}

void test('setLaunchboxMatchDecision refuses bad pairs', async () => {
  const noGame = new FakePool();
  noGame.game = null;
  await assertRefused(noGame, /No game 15/);

  const wishlist = new FakePool();
  wishlist.game = { title: 'Fallout 3', list_type: 'wishlist', custom_platform_igdb_id: null };
  await assertRefused(wishlist, /not in the Collection/);

  const noEntry = new FakePool();
  noEntry.entry = null;
  await assertRefused(noEntry, /No LaunchBox entry fo3goty/);

  const otherPlatform = new FakePool();
  otherPlatform.entry = { title: 'Brain Lord', platform_name: 'SNES', platform_igdb_ids: [19] };
  await assertRefused(otherPlatform, /is on SNES, not the game's platform/);
});

void test('clearLaunchboxMatchDecision deletes only manual decisions, under the scan lock', async () => {
  const pool = new FakePool();
  assert.equal(await clearLaunchboxMatchDecision(pool as unknown as Pool, PAIR), true);
  assert.ok(pool.ran(/pg_advisory_xact_lock/));
  assert.ok(pool.ran(/state IN \('confirmed', 'rejected'\)/));
  assertCopiesRewrittenAfterCommit(pool);

  const none = new FakePool();
  none.deleted = 0;
  assert.equal(await clearLaunchboxMatchDecision(none as unknown as Pool, PAIR), false);
  assert.equal(none.ran(/sourceCopies/), false);
});
