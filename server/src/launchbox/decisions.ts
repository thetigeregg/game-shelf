import type { Pool } from 'pg';

export type LaunchboxMatchDecision = 'confirmed' | 'rejected';

export interface LaunchboxMatchPair {
  igdbGameId: string;
  platformIgdbId: number;
  launchboxGameId: string;
}

/** The pair names a game or LaunchBox entry that doesn't exist. */
export class LaunchboxDecisionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LaunchboxDecisionError';
  }
}

/**
 * Confirms or rejects a game–entry pair. Scans never change a decision: a rejected pair is never
 * matched or suggested again, and a confirmed pair stays matched. Deciding on a pair that has
 * an automatic row keeps that row's tier and score; any other pair is recorded as `manual`.
 */
export async function setLaunchboxMatchDecision(
  pool: Pool,
  pair: LaunchboxMatchPair,
  decision: LaunchboxMatchDecision
): Promise<void> {
  await assertPairExists(pool, pair);
  await pool.query(
    `
    INSERT INTO launchbox_matches (
      igdb_game_id, platform_igdb_id, launchbox_game_id, state, tier, matched_via, matched_at
    ) VALUES ($1, $2, $3, $4, 'manual', 'manual', NOW())
    ON CONFLICT (igdb_game_id, platform_igdb_id, launchbox_game_id) DO UPDATE SET
      state = EXCLUDED.state,
      matched_at = EXCLUDED.matched_at
    `,
    [pair.igdbGameId, pair.platformIgdbId, pair.launchboxGameId, decision]
  );
}

/** Removes a decision. The next scan treats the pair like any other. Returns false if none. */
export async function clearLaunchboxMatchDecision(
  pool: Pool,
  pair: LaunchboxMatchPair
): Promise<boolean> {
  const result = await pool.query(
    `DELETE FROM launchbox_matches
     WHERE igdb_game_id = $1 AND platform_igdb_id = $2 AND launchbox_game_id = $3
       AND state IN ('confirmed', 'rejected')`,
    [pair.igdbGameId, pair.platformIgdbId, pair.launchboxGameId]
  );
  return (result.rowCount ?? 0) > 0;
}

async function assertPairExists(pool: Pool, pair: LaunchboxMatchPair): Promise<void> {
  const game = await pool.query(
    `SELECT 1 FROM games WHERE igdb_game_id = $1 AND platform_igdb_id = $2`,
    [pair.igdbGameId, pair.platformIgdbId]
  );
  if ((game.rowCount ?? 0) === 0) {
    throw new LaunchboxDecisionError(
      `No game ${pair.igdbGameId} on platform ${String(pair.platformIgdbId)}`
    );
  }
  const entry = await pool.query(
    `SELECT 1 FROM launchbox_entries WHERE launchbox_game_id = $1 AND removed_at IS NULL`,
    [pair.launchboxGameId]
  );
  if ((entry.rowCount ?? 0) === 0) {
    throw new LaunchboxDecisionError(`No LaunchBox entry ${pair.launchboxGameId}`);
  }
}
