import type { Pool } from 'pg';

/**
 * Sync log compaction: delete every sync event that a later event for the same entity
 * (entity_type + entity_key) supersedes, so the log holds one event per entity.
 *
 * Safe for every device, whatever its cursor:
 * - A device past a deleted event already applied it.
 * - A device before it will still pull the later event for that entity, which is the state the
 *   deleted one was replaced by. Pulls apply events independently (a game upsert carries the
 *   full payload; a delete carries the identity), so skipping superseded ones changes nothing.
 * - The newest event overall is never superseded, so MAX(event_id), the cursor new devices and
 *   pushes report, never moves backwards.
 * Delete events are kept (when they are the latest for their entity) so devices still remove
 * the entity.
 */

export const DEFAULT_SYNC_COMPACTION_BATCH_SIZE = 5_000;
const MAX_SYNC_COMPACTION_BATCH_SIZE = 50_000;
export const DEFAULT_SYNC_COMPACTION_MAX_BATCHES = 1_000;

/** setInterval's largest delay; Node resets anything above it to 1 ms. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/** The scheduler delay for SYNC_COMPACTION_INTERVAL_HOURS, capped at about 24.8 days. */
export function syncCompactionIntervalMs(hours: number): number {
  return Math.min(Math.max(1, hours) * 60 * 60 * 1000, MAX_TIMER_DELAY_MS);
}

export interface SyncCompactionStats {
  totalEvents: number;
  supersededEvents: number;
  supersededBytes: number;
}

export interface SyncCompactionResult {
  deletedCount: number;
  batches: number;
  /** True when it stopped at maxBatches with superseded events still left. */
  truncated: boolean;
}

type Queryable = Pick<Pool, 'query'>;

interface CountRow {
  total_events: string | number;
  superseded_events: string | number;
  superseded_bytes: string | number | null;
}

/** Counts what a compaction would delete, without changing anything. */
export async function readSyncCompactionStats(pool: Queryable): Promise<SyncCompactionStats> {
  const result = await pool.query<CountRow>(
    `
    SELECT
      (SELECT COUNT(*) FROM sync_events) AS total_events,
      COUNT(*) AS superseded_events,
      COALESCE(SUM(pg_column_size(e.payload)), 0) AS superseded_bytes
    FROM sync_events e
    WHERE EXISTS (
      SELECT 1
      FROM sync_events newer
      WHERE newer.entity_type = e.entity_type
        AND newer.entity_key = e.entity_key
        AND newer.event_id > e.event_id
    )
    `
  );
  const row = result.rows[0] as CountRow | undefined;
  return {
    totalEvents: toCount(row?.total_events),
    supersededEvents: toCount(row?.superseded_events),
    supersededBytes: toCount(row?.superseded_bytes),
  };
}

/**
 * Deletes superseded events in batches of `batchSize` (oldest first), so each statement stays
 * short and other writers aren't blocked for long.
 */
export async function compactSyncEvents(
  pool: Queryable,
  options: { batchSize?: number; maxBatches?: number } = {}
): Promise<SyncCompactionResult> {
  const batchSize = clampPositiveInteger(
    options.batchSize,
    DEFAULT_SYNC_COMPACTION_BATCH_SIZE,
    MAX_SYNC_COMPACTION_BATCH_SIZE
  );
  const maxBatches = clampPositiveInteger(
    options.maxBatches,
    DEFAULT_SYNC_COMPACTION_MAX_BATCHES,
    Number.MAX_SAFE_INTEGER
  );

  let deletedCount = 0;
  let batches = 0;

  while (batches < maxBatches) {
    const result = await pool.query(
      `
      WITH superseded AS (
        SELECT e.event_id
        FROM sync_events e
        WHERE EXISTS (
          SELECT 1
          FROM sync_events newer
          WHERE newer.entity_type = e.entity_type
            AND newer.entity_key = e.entity_key
            AND newer.event_id > e.event_id
        )
        ORDER BY e.event_id ASC
        LIMIT $1
      )
      DELETE FROM sync_events
      WHERE event_id IN (SELECT event_id FROM superseded)
      `,
      [batchSize]
    );
    const deleted = result.rowCount ?? 0;
    batches += 1;
    deletedCount += deleted;

    if (deleted < batchSize) {
      return { deletedCount, batches, truncated: false };
    }
  }

  return { deletedCount, batches, truncated: true };
}

function clampPositiveInteger(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isInteger(value) || value < 1) {
    return fallback;
  }
  return Math.min(value, max);
}

function toCount(value: string | number | null | undefined): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(value ?? '0', 10);
  return Number.isFinite(parsed) ? parsed : 0;
}
