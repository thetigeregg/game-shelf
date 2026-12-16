import { config } from '../config.js';
import { createPool } from '../db.js';
import {
  compactSyncEvents,
  readSyncCompactionStats,
  type SyncCompactionStats,
} from '../sync-compaction.js';

// Usage (from server/, or inside the API container):
//   npm run sync:compact             dry run: counts what compaction would delete
//   npm run sync:compact -- --apply  deletes superseded sync events
// The background worker also compacts on a schedule (SYNC_COMPACTION_* settings).

function formatStats(stats: SyncCompactionStats): Record<string, number | string> {
  return {
    totalEvents: stats.totalEvents,
    supersededEvents: stats.supersededEvents,
    remainingAfterCompaction: stats.totalEvents - stats.supersededEvents,
    supersededPayloadMb: (stats.supersededBytes / (1024 * 1024)).toFixed(1),
  };
}

async function main(): Promise<void> {
  const apply = process.argv.slice(2).includes('--apply');
  const pool = await createPool(config.postgresUrl, { migrate: false });

  try {
    console.info('[sync-compaction] before', formatStats(await readSyncCompactionStats(pool)));
    if (!apply) {
      console.info('[sync-compaction] dry run: nothing deleted. Re-run with --apply to compact.');
      return;
    }
    const result = await compactSyncEvents(pool, { batchSize: config.syncCompactionBatchSize });
    console.info('[sync-compaction] compacted', result);
    console.info('[sync-compaction] after', formatStats(await readSyncCompactionStats(pool)));
  } finally {
    await pool.end();
  }
}

await main();
