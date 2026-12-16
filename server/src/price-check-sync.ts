import { isDeepStrictEqual } from 'node:util';
import type { Pool } from 'pg';

/**
 * A price check stamps its check time into the game payload even when the price is unchanged.
 * Syncing every such check appended a full game payload per check (hundreds per wishlist game).
 * A check that changes only its check-time fields syncs only once the devices' copy of that
 * time is at least this old, so devices are never more than a week behind on "checked".
 * Any other change (price, match, URL, …) syncs right away.
 */
export const PRICE_CHECK_SYNC_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** True when the payloads differ, and only in the given check-time fields. */
export function isCheckTimeOnlyChange(
  previous: Record<string, unknown>,
  next: Record<string, unknown>,
  checkTimeKeys: readonly string[]
): boolean {
  let changed = false;
  for (const key of new Set([...Object.keys(previous), ...Object.keys(next)])) {
    if (isDeepStrictEqual(previous[key], next[key])) {
      continue;
    }
    if (!checkTimeKeys.includes(key)) {
      return false;
    }
    changed = true;
  }
  return changed;
}

/**
 * Whether a price check's payload change should be appended to the sync log. `checkTimeKey`
 * is the source's own check time (for example steamPriceFetchedAt), read from the game's
 * latest sync event: the value devices have.
 */
export async function shouldSyncPriceCheck(
  pool: Pick<Pool, 'query'>,
  params: {
    entityKey: string;
    previousPayload: Record<string, unknown>;
    nextPayload: Record<string, unknown>;
    checkTimeKey: string;
    checkTimeKeys: readonly string[];
    nowMs?: number;
  }
): Promise<boolean> {
  if (!isCheckTimeOnlyChange(params.previousPayload, params.nextPayload, params.checkTimeKeys)) {
    return true;
  }

  const result = await pool.query<{ checked_at: string | null }>(
    `
    SELECT payload->>$2 AS checked_at
    FROM sync_events
    WHERE entity_type = 'game'
      AND entity_key = $1
    ORDER BY event_id DESC
    LIMIT 1
    `,
    [params.entityKey, params.checkTimeKey]
  );
  const row = result.rows[0] as { checked_at: string | null } | undefined;
  const syncedCheckMs = Date.parse(row?.checked_at ?? '');
  if (!Number.isFinite(syncedCheckMs)) {
    return true;
  }
  return (params.nowMs ?? Date.now()) - syncedCheckMs >= PRICE_CHECK_SYNC_MAX_AGE_MS;
}
