import { Pool } from 'pg';
import { config } from '../config.js';
import { isEmulationCompatStatus } from '../../../shared/emulation-compat-status.mjs';
import { applyGamePayloadPatch } from '../game-payload-patch.js';
import { maybeSendCompatibilityStatusNotification } from '../compat-status-notifications.js';
import { COMPAT_PLATFORM_MAP, getCompatPlatformConfig } from './platform-map.js';
import { findBestTitleMatch } from './title-similarity.js';

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export interface CompatSourceEntry {
  rawTitle: string;
  rawLabel: string;
  normalizedStatus: string;
  sourceId: string | null;
  sourceUrl: string | null;
}

interface OwnedGameRow {
  igdb_game_id: string;
  title: string;
  match_locked: boolean;
  normalized_status: string | null;
  raw_source_id: string | null;
  match_query_title: string | null;
  payload_compat_status: string | null;
}

// pg hands TIMESTAMPTZ columns back as Date objects; ISO strings are accepted too.
type CompatTimestamp = Date | string | null;

export interface CompatSourceStateRow {
  platform_igdb_id: number;
  last_refreshed_at: CompatTimestamp;
  next_retry_at: CompatTimestamp;
}

// The compat-scraper answered and reported that its upstream source failed (or never
// answered in time). Only these failures back off: local trouble — scraper unreachable,
// a database error, a manual dump that hasn't been placed yet — retries on the next tick.
export class CompatUpstreamError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'CompatUpstreamError';
  }
}

export function isCompatRefreshDue(
  lastRefreshedAt: CompatTimestamp,
  refreshDays: number,
  now: Date
): boolean {
  if (!lastRefreshedAt) {
    return true;
  }

  const refreshedAtMs = new Date(lastRefreshedAt).getTime();
  if (!Number.isFinite(refreshedAtMs)) {
    return true;
  }

  const ageMs = now.getTime() - refreshedAtMs;
  return ageMs >= Math.max(1, refreshDays) * ONE_DAY_MS;
}

export function isCompatRetryBackoffActive(nextRetryAt: CompatTimestamp, now: Date): boolean {
  if (!nextRetryAt) {
    return false;
  }

  const nextRetryAtMs = new Date(nextRetryAt).getTime();
  if (!Number.isFinite(nextRetryAtMs)) {
    return false;
  }

  return nextRetryAtMs > now.getTime();
}

// Scheduled eligibility: stale enough to refresh and not waiting out a failure backoff.
export function isCompatPlatformDue(state: CompatSourceStateRow | undefined, now: Date): boolean {
  return (
    isCompatRefreshDue(state?.last_refreshed_at ?? null, config.compatPeriodicRefreshDays, now) &&
    !isCompatRetryBackoffActive(state?.next_retry_at ?? null, now)
  );
}

export async function loadCompatSourceStates(
  pool: Pool
): Promise<Map<number, CompatSourceStateRow>> {
  const result = await pool.query<CompatSourceStateRow>(
    `SELECT platform_igdb_id, last_refreshed_at, next_retry_at FROM emulation_compat_source_state`
  );

  return new Map(result.rows.map((row) => [row.platform_igdb_id, row]));
}

// Node's fetch reports network failures as a bare "fetch failed"; the actual reason
// (ENOTFOUND, ECONNREFUSED, ...) only lives on error.cause.
export function describeErrorCause(error: unknown): { cause?: string; causeCode?: string } {
  if (!(error instanceof Error) || error.cause === undefined || error.cause === null) {
    return {};
  }

  const cause: unknown = error.cause;
  if (!(cause instanceof Error)) {
    return { cause: String(cause) };
  }

  const code: unknown = (cause as { code?: unknown }).code;
  return {
    cause: cause.message.length > 0 ? cause.message : cause.name,
    ...(typeof code === 'string' ? { causeCode: code } : {}),
  };
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function fetchCompatList(
  platformIgdbId: number
): Promise<{ emulator: string; sourceUrl: string | null; entries: CompatSourceEntry[] }> {
  const baseUrl = config.compatScraperBaseUrl.replace(/\/$/, '');
  let response: Response;
  try {
    response = await fetchWithTimeout(
      `${baseUrl}/v1/compat/${String(platformIgdbId)}`,
      {
        headers:
          config.compatScraperToken.length > 0
            ? { Authorization: `Bearer ${config.compatScraperToken}` }
            : {},
      },
      config.compatScraperRequestTimeoutMs
    );
  } catch (error) {
    // The scraper accepted the request but its upstream fetch outlasted our timeout.
    if (error instanceof Error && error.name === 'AbortError') {
      throw new CompatUpstreamError('compat-scraper request timed out', { cause: error });
    }
    throw error;
  }

  if (!response.ok) {
    const message = `compat-scraper request failed with status ${String(response.status)}`;
    // 502 is the scraper's "upstream source failed"; anything else (auth, unknown
    // platform, a manual dump that isn't there yet) is ours to fix, not to wait out.
    throw response.status === 502 ? new CompatUpstreamError(message) : new Error(message);
  }

  const body = (await response.json()) as {
    emulator: string;
    sourceUrl: string | null;
    entries: CompatSourceEntry[];
  };

  return body;
}

async function loadOwnedGamesForPlatform(
  pool: Pool,
  platformIgdbId: number
): Promise<OwnedGameRow[]> {
  const result = await pool.query<OwnedGameRow>(
    `
    SELECT
      g.igdb_game_id,
      BTRIM(COALESCE(g.payload->>'title', '')) AS title,
      COALESCE(ecs.match_locked, FALSE) AS match_locked,
      ecs.normalized_status AS normalized_status,
      ecs.raw_source_id AS raw_source_id,
      ecs.match_query_title AS match_query_title,
      g.payload->>'compatStatus' AS payload_compat_status
    FROM games g
    LEFT JOIN emulation_compat_status ecs
      ON ecs.igdb_game_id = g.igdb_game_id AND ecs.platform_igdb_id = g.platform_igdb_id
    WHERE g.platform_igdb_id = $1
      AND (g.payload->>'listType') IN ('collection', 'wishlist')
      AND BTRIM(COALESCE(g.payload->>'title', '')) <> ''
    `,
    [platformIgdbId]
  );

  return result.rows;
}

const MIN_MATCH_SCORE = 20;

async function notifyCompatStatusChangeBestEffort(
  pool: Pool,
  params: {
    igdbGameId: string;
    platformIgdbId: number;
    title: string;
    platformDisplayName: string;
    previousStatus: string | null;
    nextStatus: string;
  }
): Promise<void> {
  try {
    await maybeSendCompatibilityStatusNotification(pool, params);
  } catch (error) {
    console.error('[emulation-compat] compat_status_notification_failed', {
      igdbGameId: params.igdbGameId,
      platformIgdbId: params.platformIgdbId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function refreshCompatSource(
  pool: Pool,
  platformIgdbId: number,
  options: { applyFailureBackoff?: boolean } = {}
): Promise<void> {
  const platformConfig = getCompatPlatformConfig(platformIgdbId);
  if (!platformConfig) {
    throw new Error(`Platform ${String(platformIgdbId)} is not compat-eligible.`);
  }

  const now = new Date();

  try {
    const { emulator, sourceUrl, entries } = await fetchCompatList(platformIgdbId);
    const ownedGames = await loadOwnedGamesForPlatform(pool, platformIgdbId);

    // Bound rows (match_locked) are pinned to a specific upstream entry rather than
    // a status — every refresh, look that entry up again by identity and take
    // whatever status it currently reports, instead of re-running fuzzy matching.
    const boundGames = ownedGames.filter((game) => game.match_locked);
    // Unbound games below this emulator's best reachable status are the only ones
    // that can still improve, so that's the only set worth fuzzy-matching.
    const unboundCandidates = ownedGames.filter(
      (game) => !game.match_locked && game.normalized_status !== platformConfig.bestStatus
    );

    let matchedCount = ownedGames.filter((game) => game.normalized_status !== null).length;
    const payloadPatchedGameIds = new Set<string>();

    for (const game of boundGames) {
      const entry = game.raw_source_id
        ? entries.find((candidate) => candidate.sourceId === game.raw_source_id)
        : entries.find(
            (candidate) =>
              candidate.rawTitle.trim().toLowerCase() ===
              (game.match_query_title ?? '').trim().toLowerCase()
          );

      if (!entry) {
        continue;
      }

      const normalizedStatus = isEmulationCompatStatus(entry.normalizedStatus)
        ? entry.normalizedStatus
        : 'incomplete';

      await pool.query(
        `
        UPDATE emulation_compat_status SET
          emulator = $3,
          normalized_status = $4,
          raw_label = $5,
          raw_source_id = $6,
          source_url = $7,
          matched_at = $8,
          updated_at = NOW()
        WHERE igdb_game_id = $1 AND platform_igdb_id = $2
        `,
        [
          game.igdb_game_id,
          platformIgdbId,
          emulator,
          normalizedStatus,
          entry.rawLabel,
          entry.sourceId,
          entry.sourceUrl,
          now.toISOString(),
        ]
      );

      payloadPatchedGameIds.add(game.igdb_game_id);
      await applyGamePayloadPatch(pool, game.igdb_game_id, platformIgdbId, {
        compatStatus: normalizedStatus,
      });

      if (game.normalized_status !== normalizedStatus) {
        await notifyCompatStatusChangeBestEffort(pool, {
          igdbGameId: game.igdb_game_id,
          platformIgdbId,
          title: game.title,
          platformDisplayName: platformConfig.notificationDisplayName ?? platformConfig.displayName,
          previousStatus: game.normalized_status,
          nextStatus: normalizedStatus,
        });
      }
    }

    for (const game of unboundCandidates) {
      const best = findBestTitleMatch(game.title, entries, (entry) => entry.rawTitle);

      if (!best || best.score < MIN_MATCH_SCORE) {
        continue;
      }

      const normalizedStatus = isEmulationCompatStatus(best.candidate.normalizedStatus)
        ? best.candidate.normalizedStatus
        : 'incomplete';

      await pool.query(
        `
        INSERT INTO emulation_compat_status (
          igdb_game_id, platform_igdb_id, emulator, normalized_status, raw_label,
          raw_source_id, source_url, match_confidence, match_query_title,
          match_locked, enrichment_retry, matched_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, FALSE, '{}'::jsonb, $10, NOW())
        ON CONFLICT (igdb_game_id, platform_igdb_id) DO UPDATE SET
          emulator = EXCLUDED.emulator,
          normalized_status = EXCLUDED.normalized_status,
          raw_label = EXCLUDED.raw_label,
          raw_source_id = EXCLUDED.raw_source_id,
          source_url = EXCLUDED.source_url,
          match_confidence = EXCLUDED.match_confidence,
          match_query_title = EXCLUDED.match_query_title,
          matched_at = EXCLUDED.matched_at,
          updated_at = NOW()
        WHERE emulation_compat_status.match_locked = FALSE
        `,
        [
          game.igdb_game_id,
          platformIgdbId,
          emulator,
          normalizedStatus,
          best.candidate.rawLabel,
          best.candidate.sourceId,
          best.candidate.sourceUrl,
          best.score,
          game.title,
          now.toISOString(),
        ]
      );

      if (game.normalized_status === null) {
        matchedCount += 1;
      }

      payloadPatchedGameIds.add(game.igdb_game_id);
      await applyGamePayloadPatch(pool, game.igdb_game_id, platformIgdbId, {
        compatStatus: normalizedStatus,
      });

      if (game.normalized_status !== normalizedStatus) {
        await notifyCompatStatusChangeBestEffort(pool, {
          igdbGameId: game.igdb_game_id,
          platformIgdbId,
          title: game.title,
          platformDisplayName: platformConfig.notificationDisplayName ?? platformConfig.displayName,
          previousStatus: game.normalized_status,
          nextStatus: normalizedStatus,
        });
      }
    }

    // Backfill games whose emulation_compat_status row already reflects a status
    // that the payload hasn't caught up to — e.g. rows matched before payload
    // syncing existed, or rows sitting at bestStatus/bound that the loops above
    // don't touch every run.
    for (const game of ownedGames) {
      if (
        payloadPatchedGameIds.has(game.igdb_game_id) ||
        game.normalized_status === null ||
        game.normalized_status === game.payload_compat_status
      ) {
        continue;
      }

      await applyGamePayloadPatch(pool, game.igdb_game_id, platformIgdbId, {
        compatStatus: game.normalized_status,
      });
    }

    await pool.query(
      `
      INSERT INTO emulation_compat_source_state (
        platform_igdb_id, emulator, source_url, last_refreshed_at,
        last_refresh_status, last_refresh_error, last_entry_count, last_matched_count, updated_at
      ) VALUES ($1, $2, $3, NOW(), 'success', NULL, $4, $5, NOW())
      ON CONFLICT (platform_igdb_id) DO UPDATE SET
        emulator = EXCLUDED.emulator,
        source_url = EXCLUDED.source_url,
        last_refreshed_at = NOW(),
        last_refresh_status = 'success',
        last_refresh_error = NULL,
        consecutive_failures = 0,
        next_retry_at = NULL,
        last_entry_count = EXCLUDED.last_entry_count,
        last_matched_count = EXCLUDED.last_matched_count,
        updated_at = NOW()
      `,
      [platformIgdbId, emulator, sourceUrl, entries.length, matchedCount]
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    // A forced refresh, or a failure that isn't the upstream source's, only records the
    // error: the retry schedule the scheduler is working to stays as it was.
    if (options.applyFailureBackoff === false || !(error instanceof CompatUpstreamError)) {
      await pool.query(
        `
        INSERT INTO emulation_compat_source_state (
          platform_igdb_id, emulator, source_url, last_refresh_status, last_refresh_error, updated_at
        ) VALUES ($1, $2, $3, 'error', $4, NOW())
        ON CONFLICT (platform_igdb_id) DO UPDATE SET
          emulator = EXCLUDED.emulator,
          source_url = EXCLUDED.source_url,
          last_refresh_status = 'error',
          last_refresh_error = EXCLUDED.last_refresh_error,
          updated_at = NOW()
        `,
        [platformIgdbId, platformConfig.emulator, platformConfig.sourceUrl, message]
      );
      throw error;
    }

    const backoffBaseMinutes = Math.max(1, config.compatFailureBackoffBaseMinutes);
    const backoffMaxMinutes = Math.max(
      backoffBaseMinutes,
      Math.max(1, config.compatFailureBackoffMaxHours) * 60
    );
    // Exponential backoff (base, 2x, 4x, ... capped at max) so a broken upstream isn't
    // retried on every scheduler tick. The exponent is clamped to keep POWER() bounded.
    await pool.query(
      `
      INSERT INTO emulation_compat_source_state (
        platform_igdb_id, emulator, source_url, last_refresh_status, last_refresh_error,
        consecutive_failures, next_retry_at, updated_at
      ) VALUES ($1, $2, $3, 'error', $4, 1, NOW() + make_interval(mins => $5::int), NOW())
      ON CONFLICT (platform_igdb_id) DO UPDATE SET
        emulator = EXCLUDED.emulator,
        source_url = EXCLUDED.source_url,
        last_refresh_status = 'error',
        last_refresh_error = EXCLUDED.last_refresh_error,
        consecutive_failures = emulation_compat_source_state.consecutive_failures + 1,
        next_retry_at = NOW() + make_interval(
          mins => LEAST(
            $5::int * POWER(2, LEAST(emulation_compat_source_state.consecutive_failures, 16)),
            $6::int
          )::int
        ),
        updated_at = NOW()
      `,
      [
        platformIgdbId,
        platformConfig.emulator,
        platformConfig.sourceUrl,
        message,
        backoffBaseMinutes,
        backoffMaxMinutes,
      ]
    );
    throw error;
  }
}

export async function enqueueForcedCompatRefreshJobs(
  pool: Pool,
  options: { respectStaleness: boolean }
): Promise<{ enqueued: number; deduped: number; errors: number }> {
  const now = new Date();
  const stateByPlatform = await loadCompatSourceStates(pool);

  let enqueued = 0;
  let deduped = 0;
  let errors = 0;

  for (const platformIgdbId of getCompatEligiblePlatformIds()) {
    // An explicit force (respectStaleness: false) also bypasses the failure backoff, so
    // there is always a manual way to retry a platform immediately.
    const due =
      !options.respectStaleness || isCompatPlatformDue(stateByPlatform.get(platformIgdbId), now);

    if (!due) {
      deduped += 1;
      continue;
    }

    try {
      // Manual retries while upstream is still down must not push the scheduler's next
      // attempt further out.
      await refreshCompatSource(pool, platformIgdbId, {
        applyFailureBackoff: options.respectStaleness,
      });
      enqueued += 1;
    } catch {
      errors += 1;
    }
  }

  return { enqueued, deduped, errors };
}

function getCompatEligiblePlatformIds(): number[] {
  return [...COMPAT_PLATFORM_MAP.keys()];
}
