import type { Pool, PoolClient } from 'pg';
import { canonicalPlatformGroupId } from '../platform-groups.js';
import { syncLaunchboxSourceCopies } from './copies.js';
import { LAUNCHBOX_SCAN_LOCK_KEY } from './scan.js';

export type LaunchboxMatchDecision = 'confirmed' | 'rejected';

export interface LaunchboxMatchPair {
  igdbGameId: string;
  platformIgdbId: number;
  launchboxGameId: string;
}

/** What a decision was recorded against, for confirmation output. */
export interface LaunchboxDecisionTarget {
  gameTitle: string;
  entryTitle: string;
  entryPlatformName: string;
}

/** The pair doesn't name a Collection game and an active entry on the same platform. */
export class LaunchboxDecisionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LaunchboxDecisionError';
  }
}

interface GameRow {
  title: string | null;
  list_type: string | null;
  custom_platform_igdb_id: string | null;
}

interface EntryRow {
  title: string;
  platform_name: string;
  platform_igdb_ids: number[];
}

/**
 * Confirms or rejects a game–entry pair. Scans never change a decision: a rejected pair is never
 * matched or suggested again, and a confirmed pair stays matched. Deciding on a pair that has
 * an automatic row keeps that row's tier and score; any other pair is recorded as `manual`.
 * Holds the scan lock, so a scan never runs on decisions read before this one, and keeps it
 * while the game's `sourceCopies` are rewritten, so the change reaches devices without waiting
 * for a scan and a scan's copy rewrite can't interleave with it.
 */
export async function setLaunchboxMatchDecision(
  pool: Pool,
  pair: LaunchboxMatchPair,
  decision: LaunchboxMatchDecision
): Promise<LaunchboxDecisionTarget> {
  return withDecisionLock(pool, pair, async (client) => {
    const target = await loadTarget(client, pair);
    await client.query(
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
    return { result: target, changed: true };
  });
}

/**
 * Removes a decision and rewrites the game's `sourceCopies`. A pair the scan matched goes back to
 * the state the scan gave it (`suggested` for a review-tier match, else `auto`), so undoing a
 * decision brings the suggestion back; a manual pair is deleted. The next scan treats the pair
 * like any other. Returns false if there was none.
 */
export async function clearLaunchboxMatchDecision(
  pool: Pool,
  pair: LaunchboxMatchPair
): Promise<boolean> {
  return withDecisionLock(pool, pair, async (client) => {
    const params = [pair.igdbGameId, pair.platformIgdbId, pair.launchboxGameId];
    const restored = await client.query(
      `UPDATE launchbox_matches
       SET state = CASE WHEN tier = 'review' THEN 'suggested' ELSE 'auto' END
       WHERE igdb_game_id = $1 AND platform_igdb_id = $2 AND launchbox_game_id = $3
         AND state IN ('confirmed', 'rejected') AND tier <> 'manual'`,
      params
    );
    const deleted = await client.query(
      `DELETE FROM launchbox_matches
       WHERE igdb_game_id = $1 AND platform_igdb_id = $2 AND launchbox_game_id = $3
         AND state IN ('confirmed', 'rejected') AND tier = 'manual'`,
      params
    );
    const cleared = (restored.rowCount ?? 0) + (deleted.rowCount ?? 0) > 0;
    return { result: cleared, changed: cleared };
  });
}

/**
 * Runs `work` in a transaction while holding the scan lock at session level, then, still holding
 * it, rewrites the game's `sourceCopies` if `work` changed anything. A failed rewrite is logged,
 * not thrown: the decision is already committed, and the next scan writes the copies again.
 */
async function withDecisionLock<T>(
  pool: Pool,
  pair: LaunchboxMatchPair,
  work: (client: PoolClient) => Promise<{ result: T; changed: boolean }>
): Promise<T> {
  const client = await pool.connect();
  let locked = false;
  let destroyClient = false;
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LAUNCHBOX_SCAN_LOCK_KEY]);
    locked = true;

    let outcome: { result: T; changed: boolean };
    await client.query('BEGIN');
    try {
      outcome = await work(client);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }

    if (outcome.changed) {
      try {
        await syncLaunchboxSourceCopies(pool, {
          igdbGameId: pair.igdbGameId,
          platformIgdbId: pair.platformIgdbId,
        });
      } catch (error) {
        console.warn('[launchbox] source_copies_rewrite_failed', {
          igdbGameId: pair.igdbGameId,
          platformIgdbId: pair.platformIgdbId,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return outcome.result;
  } finally {
    if (locked) {
      try {
        await client.query('SELECT pg_advisory_unlock($1)', [LAUNCHBOX_SCAN_LOCK_KEY]);
      } catch {
        // Ending the session is the only other way to free a session-level lock.
        destroyClient = true;
      }
    }
    client.release(destroyClient);
  }
}

async function loadTarget(
  client: PoolClient,
  pair: LaunchboxMatchPair
): Promise<LaunchboxDecisionTarget> {
  const game = await client.query<GameRow>(
    `SELECT payload->>'title' AS title, payload->>'listType' AS list_type,
            payload->>'customPlatformIgdbId' AS custom_platform_igdb_id
     FROM games WHERE igdb_game_id = $1 AND platform_igdb_id = $2`,
    [pair.igdbGameId, pair.platformIgdbId]
  );
  const gameRow = game.rows.at(0);
  if (!gameRow) {
    throw new LaunchboxDecisionError(
      `No game ${pair.igdbGameId} on platform ${String(pair.platformIgdbId)}`
    );
  }
  if (gameRow.list_type !== 'collection') {
    throw new LaunchboxDecisionError(`Game ${pair.igdbGameId} is not in the Collection`);
  }

  const entry = await client.query<EntryRow>(
    `SELECT title, platform_name, platform_igdb_ids
     FROM launchbox_entries WHERE launchbox_game_id = $1 AND removed_at IS NULL`,
    [pair.launchboxGameId]
  );
  const entryRow = entry.rows.at(0);
  if (!entryRow) {
    throw new LaunchboxDecisionError(`No LaunchBox entry ${pair.launchboxGameId}`);
  }

  const customPlatform = Number.parseInt(gameRow.custom_platform_igdb_id ?? '', 10);
  const gameGroups = new Set(
    [pair.platformIgdbId, customPlatform]
      .filter((id) => Number.isInteger(id) && id > 0)
      .map(canonicalPlatformGroupId)
  );
  if (!entryRow.platform_igdb_ids.some((id) => gameGroups.has(canonicalPlatformGroupId(id)))) {
    throw new LaunchboxDecisionError(
      `LaunchBox entry "${entryRow.title}" is on ${entryRow.platform_name}, not the game's platform`
    );
  }

  return {
    gameTitle: gameRow.title ?? pair.igdbGameId,
    entryTitle: entryRow.title,
    entryPlatformName: entryRow.platform_name,
  };
}
