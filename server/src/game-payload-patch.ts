import type { Pool, PoolClient } from 'pg';

// Kept apart from release-monitor.ts so lightweight callers (the LaunchBox CLI) don't import
// the metadata worker, which reformats the console on import.

export async function applyGamePayloadPatch(
  pool: Pool,
  igdbGameId: string,
  platformIgdbId: number,
  payloadPatch: Record<string, unknown>
): Promise<void> {
  // Intentionally use a dedicated transaction so game payload and sync event
  // are committed atomically. Callers serialize concurrent writers themselves:
  // release-monitor handlers hold withGameLock (session-scoped, held for the
  // entire handler); LaunchBox copy rewrites hold the LaunchBox scan lock.
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    const updateResult = await client.query<{ payload: unknown }>(
      `
      UPDATE games
      SET payload = games.payload || $3::jsonb, updated_at = NOW()
      WHERE igdb_game_id = $1
        AND platform_igdb_id = $2
        AND games.payload IS DISTINCT FROM (games.payload || $3::jsonb)
      RETURNING payload
      `,
      [igdbGameId, platformIgdbId, JSON.stringify(payloadPatch)]
    );
    const updatedPayload =
      updateResult.rows[0]?.payload && typeof updateResult.rows[0].payload === 'object'
        ? (updateResult.rows[0].payload as Record<string, unknown>)
        : null;
    if (!updatedPayload) {
      await client.query('COMMIT');
      return;
    }
    await appendSyncEvent(
      client,
      'game',
      `${igdbGameId}::${String(platformIgdbId)}`,
      'upsert',
      updatedPayload
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function appendSyncEvent(
  client: PoolClient,
  entityType: 'game',
  entityKey: string,
  operation: 'upsert',
  payload: unknown
): Promise<void> {
  await client.query(
    `
    INSERT INTO sync_events (entity_type, entity_key, operation, payload, server_timestamp)
    VALUES ($1, $2, $3, $4::jsonb, NOW())
    `,
    [entityType, entityKey, operation, JSON.stringify(payload)]
  );
}
