import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compactSyncEvents,
  DEFAULT_SYNC_COMPACTION_BATCH_SIZE,
  readSyncCompactionStats,
  syncCompactionIntervalMs,
} from './sync-compaction.js';

interface RecordedQuery {
  sql: string;
  params: unknown[] | undefined;
}

function fakePool(responses: { rowCount?: number | null; rows?: unknown[] }[]): {
  pool: { query: (sql: string, params?: unknown[]) => Promise<unknown> };
  queries: RecordedQuery[];
} {
  const queries: RecordedQuery[] = [];
  return {
    queries,
    pool: {
      query: (sql: string, params?: unknown[]) => {
        queries.push({ sql, params });
        const response = responses.shift() ?? { rowCount: 0, rows: [] };
        return Promise.resolve({ rows: [], ...response });
      },
    },
  };
}

type CompactionPool = Parameters<typeof compactSyncEvents>[0];

void test('compactSyncEvents deletes batches until one comes back short', async () => {
  const { pool, queries } = fakePool([{ rowCount: 2 }, { rowCount: 2 }, { rowCount: 1 }]);

  const result = await compactSyncEvents(pool as unknown as CompactionPool, { batchSize: 2 });

  assert.deepEqual(result, { deletedCount: 5, batches: 3, truncated: false });
  assert.equal(queries.length, 3);
  assert.deepEqual(queries[0]?.params, [2]);
  assert.match(queries[0]?.sql ?? '', /DELETE FROM sync_events/);
  assert.match(queries[0]?.sql ?? '', /newer\.event_id > e\.event_id/);
});

void test('compactSyncEvents stops at maxBatches and reports truncation', async () => {
  const { pool, queries } = fakePool([{ rowCount: 3 }, { rowCount: 3 }, { rowCount: 3 }]);

  const result = await compactSyncEvents(pool as unknown as CompactionPool, {
    batchSize: 3,
    maxBatches: 2,
  });

  assert.deepEqual(result, { deletedCount: 6, batches: 2, truncated: true });
  assert.equal(queries.length, 2);
});

void test('compactSyncEvents uses the default batch size for invalid values and caps large ones', async () => {
  const invalid = fakePool([{ rowCount: null }]);
  const result = await compactSyncEvents(invalid.pool as unknown as CompactionPool, {
    batchSize: 0,
    maxBatches: -1,
  });
  assert.deepEqual(result, { deletedCount: 0, batches: 1, truncated: false });
  assert.deepEqual(invalid.queries[0]?.params, [DEFAULT_SYNC_COMPACTION_BATCH_SIZE]);

  const defaults = fakePool([{ rowCount: 0 }]);
  await compactSyncEvents(defaults.pool as unknown as CompactionPool);
  assert.deepEqual(defaults.queries[0]?.params, [DEFAULT_SYNC_COMPACTION_BATCH_SIZE]);

  const large = fakePool([{ rowCount: 0 }]);
  await compactSyncEvents(large.pool as unknown as CompactionPool, { batchSize: 10_000_000 });
  assert.deepEqual(large.queries[0]?.params, [50_000]);
});

void test('readSyncCompactionStats parses counts from strings and numbers', async () => {
  const { pool } = fakePool([
    { rows: [{ total_events: '10', superseded_events: 7, superseded_bytes: null }] },
  ]);

  assert.deepEqual(await readSyncCompactionStats(pool as unknown as CompactionPool), {
    totalEvents: 10,
    supersededEvents: 7,
    supersededBytes: 0,
  });
});

void test('readSyncCompactionStats returns zeros for an empty or odd result', async () => {
  const empty = fakePool([{ rows: [] }]);
  assert.deepEqual(await readSyncCompactionStats(empty.pool as unknown as CompactionPool), {
    totalEvents: 0,
    supersededEvents: 0,
    supersededBytes: 0,
  });

  const odd = fakePool([
    { rows: [{ total_events: 'abc', superseded_events: '2', superseded_bytes: '2048' }] },
  ]);
  assert.deepEqual(await readSyncCompactionStats(odd.pool as unknown as CompactionPool), {
    totalEvents: 0,
    supersededEvents: 2,
    supersededBytes: 2048,
  });
});

void test('syncCompactionIntervalMs converts hours and stays within the timer limit', () => {
  assert.equal(syncCompactionIntervalMs(24), 86_400_000);
  assert.equal(syncCompactionIntervalMs(0), 3_600_000);
  assert.equal(syncCompactionIntervalMs(596), 2_145_600_000);
  assert.equal(syncCompactionIntervalMs(720), 2_147_483_647);
});
