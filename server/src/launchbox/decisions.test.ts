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
  gameExists = true;
  entryExists = true;
  deleted = 1;

  query(sql: string, params: unknown[] = []) {
    this.queries.push({ sql, params });
    if (sql.includes('FROM games')) {
      return Promise.resolve({ rows: [], rowCount: this.gameExists ? 1 : 0 });
    }
    if (sql.includes('FROM launchbox_entries')) {
      return Promise.resolve({ rows: [], rowCount: this.entryExists ? 1 : 0 });
    }
    if (sql.includes('DELETE FROM launchbox_matches')) {
      return Promise.resolve({ rows: [], rowCount: this.deleted });
    }
    return Promise.resolve({ rows: [], rowCount: 1 });
  }
}

const PAIR = { igdbGameId: '15', platformIgdbId: 6, launchboxGameId: 'fo3goty' };

void test('setLaunchboxMatchDecision upserts the decision and keeps an automatic row tier', async () => {
  const pool = new FakePool();
  await setLaunchboxMatchDecision(pool as unknown as Pool, PAIR, 'rejected');

  const upsert = pool.queries.find((query) => query.sql.includes('INSERT INTO launchbox_matches'));
  assert.ok(upsert);
  assert.deepEqual(upsert.params, ['15', 6, 'fo3goty', 'rejected']);
  assert.match(upsert.sql, /DO UPDATE SET\s+state = EXCLUDED\.state,\s+matched_at/);
  assert.doesNotMatch(upsert.sql, /tier = EXCLUDED/);
});

void test('setLaunchboxMatchDecision refuses unknown games and entries', async () => {
  const noGame = new FakePool();
  noGame.gameExists = false;
  await assert.rejects(
    setLaunchboxMatchDecision(noGame as unknown as Pool, PAIR, 'confirmed'),
    LaunchboxDecisionError
  );

  const noEntry = new FakePool();
  noEntry.entryExists = false;
  await assert.rejects(
    setLaunchboxMatchDecision(noEntry as unknown as Pool, PAIR, 'confirmed'),
    /No LaunchBox entry fo3goty/
  );
  assert.equal(
    noEntry.queries.some((query) => query.sql.includes('INSERT')),
    false
  );
});

void test('clearLaunchboxMatchDecision deletes only manual decisions', async () => {
  const pool = new FakePool();
  assert.equal(await clearLaunchboxMatchDecision(pool as unknown as Pool, PAIR), true);
  assert.match(pool.queries[0].sql, /state IN \('confirmed', 'rejected'\)/);

  pool.deleted = 0;
  assert.equal(await clearLaunchboxMatchDecision(pool as unknown as Pool, PAIR), false);
});
