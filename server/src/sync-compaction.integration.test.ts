import assert from 'node:assert/strict';
import test from 'node:test';
import { Pool } from 'pg';
import { MIGRATIONS } from './db.js';
import { compactSyncEvents, readSyncCompactionStats } from './sync-compaction.js';

const databaseUrl =
  typeof process.env.MIGRATION_DRIFT_TEST_DATABASE_URL === 'string'
    ? process.env.MIGRATION_DRIFT_TEST_DATABASE_URL.trim()
    : '';

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

interface EventRow {
  event_id: string;
  entity_type: string;
  entity_key: string;
  operation: string;
  payload: { v?: number } | null;
}

void test(
  'compaction keeps only the newest event per entity on real postgres',
  { skip: databaseUrl.length === 0 },
  async () => {
    const schemaName = `sync_compaction_${Date.now().toString(36)}_${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    const schemaIdent = quoteIdentifier(schemaName);
    const pool = new Pool({ connectionString: databaseUrl, max: 1 });
    const client = await pool.connect();

    try {
      await client.query(`CREATE SCHEMA ${schemaIdent}`);
      await client.query(`SET search_path TO ${schemaIdent}, public`);
      // Only the sync_events migrations: the full set creates the vector extension, which races
      // with other integration tests migrating the same database in parallel.
      for (const statement of MIGRATIONS.filter((sql) => sql.includes('sync_events'))) {
        await client.query(statement);
      }

      const events: [string, string, string, number][] = [
        ['game', '1::6', 'upsert', 1],
        ['game', '2::6', 'upsert', 1],
        ['game', '1::6', 'upsert', 2],
        ['tag', '1', 'upsert', 1],
        ['game', '2::6', 'delete', 2],
        // Same key, other entity type: never superseded by the game rows.
        ['setting', '1::6', 'upsert', 1],
        ['game', '1::6', 'upsert', 3],
        ['tag', '1', 'delete', 2],
        ['game', '3::6', 'upsert', 1],
      ];
      for (const [entityType, entityKey, operation, version] of events) {
        await client.query(
          `INSERT INTO sync_events (entity_type, entity_key, operation, payload)
           VALUES ($1, $2, $3, $4::jsonb)`,
          [entityType, entityKey, operation, JSON.stringify({ v: version })]
        );
      }
      const maxBefore = await client.query<{ max: string }>(
        'SELECT MAX(event_id)::text AS max FROM sync_events'
      );

      const stats = await readSyncCompactionStats(client);
      assert.equal(stats.totalEvents, 9);
      assert.equal(stats.supersededEvents, 4);
      assert.ok(stats.supersededBytes > 0);

      // A batch size of 1 exercises several batches.
      const result = await compactSyncEvents(client, { batchSize: 1 });
      assert.deepEqual(result, { deletedCount: 4, batches: 5, truncated: false });

      const remaining = await client.query<EventRow>(
        `SELECT event_id::text, entity_type, entity_key, operation, payload
         FROM sync_events ORDER BY event_id`
      );
      assert.deepEqual(
        remaining.rows.map((row) => [
          row.entity_type,
          row.entity_key,
          row.operation,
          row.payload?.v,
        ]),
        [
          ['game', '2::6', 'delete', 2],
          ['setting', '1::6', 'upsert', 1],
          ['game', '1::6', 'upsert', 3],
          ['tag', '1', 'delete', 2],
          ['game', '3::6', 'upsert', 1],
        ]
      );
      assert.equal(remaining.rows.at(-1)?.event_id, maxBefore.rows[0]?.max);

      // Already compact: nothing left to delete.
      assert.deepEqual(await compactSyncEvents(client), {
        deletedCount: 0,
        batches: 1,
        truncated: false,
      });
      assert.equal((await readSyncCompactionStats(client)).supersededEvents, 0);
    } finally {
      await client.query(`DROP SCHEMA IF EXISTS ${schemaIdent} CASCADE`);
      client.release();
      await pool.end();
    }
  }
);
