import type { Pool, PoolClient } from 'pg';
import { isDeepStrictEqual } from 'node:util';
import { config } from './config.js';
import { BackgroundJobRepository } from './background-jobs.js';
import { sendFcmMulticast } from './fcm.js';
import { fetchMetadataPathFromWorker } from './metadata.js';
import { buildLocalApiUrl, fetchLocalApiJson, type FetchJsonResult } from './local-api-client.js';
import { clampTextWithEllipsis, MAX_NOTIFICATION_BODY } from './notification-copy-policy.js';
import {
  MAX_ACTIVE_TOKENS_PER_RUN,
  RELEASE_NOTIFICATION_EVENTS_KEY,
  RELEASE_NOTIFICATIONS_ENABLED_KEY,
} from './notification-constants.js';
import { coercePreferenceBoolean } from './preference-bool.js';
import { normalizeHltbUrl } from './hltb-cache.js';
import { readFetchedAt } from './provider-fetched-at.js';
import { isProviderMatchLocked } from './provider-match-lock.js';
import { CLIENT_WRITE_TOKEN_HEADER_NAME } from './request-security.js';
import { runWithConcurrencyLimit } from './utils/concurrency.js';

const RELEASE_NOTIFICATION_EVENT_SALE_KEY = 'sale';
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const MAX_UNRELEASED_NEXT_CHECK_MS = 15 * ONE_DAY_MS;
const QUEUED_GAME_CONTEXT_CACHE_TTL_MS = 10_000;
const DUE_SELECTION_SOURCE_ID = 'games_collection_or_wishlist_due';
const RELEASE_NOTIFICATION_FULL_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const RELEASE_NOTIFICATION_MONTH_YEAR_FORMATTER = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  year: 'numeric',
});

type ReleaseEventType =
  'release_date_set' | 'release_date_changed' | 'release_date_removed' | 'release_day';
type ReleaseState = 'unknown' | 'scheduled' | 'released';
export type ReleasePrecision = 'unknown' | 'year' | 'quarter' | 'month' | 'day';

interface DueGameRow {
  igdb_game_id: string;
  platform_igdb_id: number;
  payload: Record<string, unknown> | null;
  watch_exists: boolean;
  last_known_release_marker: string | null;
  last_known_release_precision: string | null;
  last_known_release_date: string | null;
  last_known_release_year: number | null;
  last_seen_state: string | null;
  last_hltb_refresh_at: string | null;
  last_metacritic_refresh_at: string | null;
  last_notified_release_day: string | null;
  force_hltb?: boolean;
  force_review?: boolean;
  respect_recency?: boolean;
  respect_staleness?: boolean;
  bypass_cache?: boolean;
}

interface NotificationPreferences {
  enabled: boolean;
  events: {
    set: boolean;
    changed: boolean;
    removed: boolean;
    day: boolean;
    sale: boolean;
  };
}

interface ReleaseEvent {
  type: ReleaseEventType;
  title: string;
  body: string;
  eventKey: string;
  releaseMarker: string | null;
}

interface ReleaseInfo {
  precision: ReleasePrecision;
  marker: string | null;
  date: string | null;
  year: number | null;
  display: string | null;
}

interface PlatformReleaseDate {
  platformIgdbId: number;
  precision: ReleasePrecision;
  marker: string | null;
}

interface MonitorStartResult {
  stop: () => Promise<void>;
}

interface MonitorRunStats {
  startedAtIso: string;
  dueGames: number;
  activeTokensAtStart: number;
  processedWithLock: number;
  lockSkipped: number;
  gameFailures: number;
  igdbRefreshAttempts: number;
  igdbRefreshSuccesses: number;
  hltbRefreshAttempts: number;
  hltbRefreshSuccesses: number;
  hltbRefreshTransportFailures: number;
  reviewRefreshAttempts: number;
  reviewRefreshSuccesses: number;
  reviewRefreshTransportFailures: number;
  eventsConsidered: number;
  eventsDisabled: number;
  eventsReleaseDayAlreadyNotified: number;
  eventsSkippedNoTokens: number;
  eventsSkippedDuplicate: number;
  eventsReserved: number;
  sendAttempts: number;
  sendBatchSuccess: number;
  sendBatchFailure: number;
  sendNoSuccessReservationsReleased: number;
  eventsSent: number;
  invalidTokensDeactivated: number;
  tokenCleanupRan: boolean;
  tokensDeactivatedByCleanup: number;
  tokensPrunedByCleanup: number;
}

interface MonitorRuntimeState {
  nextFcmTokenCleanupAtMs: number;
}

/* node:coverage disable */
interface QueuedGameContextCacheEntry {
  loadedAtMs: number;
  preferences: NotificationPreferences;
  activeTokenSet: Set<string>;
}

let queuedGameContextCache = new WeakMap<Pool, QueuedGameContextCacheEntry>();
let queuedGameContextInflight = new WeakMap<Pool, Promise<QueuedGameContextCacheEntry>>();

export function startReleaseMonitor(pool: Pool): MonitorStartResult {
  if (!config.releaseMonitorEnabled) {
    console.info('[release-monitor] disabled');
    return { stop: () => Promise.resolve() };
  }

  let running = false;
  let stopped = false;
  let currentRun: Promise<void> | null = null;
  const runtimeState = createMonitorRuntimeState();
  const intervalMs = Math.max(30, config.releaseMonitorIntervalSeconds) * 1000;
  console.info('[release-monitor] started', {
    intervalMs,
    batchSize: config.releaseMonitorBatchSize,
    hltbPeriodicRefreshDays: config.hltbPeriodicRefreshDays,
    metacriticPeriodicRefreshDays: config.metacriticPeriodicRefreshDays,
  });

  const runOnce = async (): Promise<void> => {
    if (stopped || running) {
      return;
    }

    running = true;
    const run = (async () => {
      await processDueGames(pool, runtimeState);
    })()
      .catch((error: unknown) => {
        console.error('[release-monitor] run_failed', error);
      })
      .finally(() => {
        running = false;
        if (currentRun === run) {
          currentRun = null;
        }
      });
    currentRun = run;
    await run;
  };

  void runOnce();
  const timer = setInterval(() => {
    void runOnce();
  }, intervalMs);

  return {
    stop: async () => {
      stopped = true;
      clearInterval(timer);
      if (currentRun) {
        await currentRun;
      }
    },
  };
}

async function processDueGames(pool: Pool, runtimeState: MonitorRuntimeState): Promise<void> {
  const stats = createMonitorRunStats();
  console.info('[release-monitor] run_started', {
    startedAtIso: stats.startedAtIso,
    batchSize: config.releaseMonitorBatchSize,
    dueSelectionSource: DUE_SELECTION_SOURCE_ID,
  });
  await runFcmTokenCleanupIfDue(pool, stats, runtimeState);

  const dueRows = await pool.query<DueGameRow>(
    `
    SELECT
      g.igdb_game_id,
      g.platform_igdb_id,
      g.payload,
      (rws.igdb_game_id IS NOT NULL) AS watch_exists,
      rws.last_known_release_marker,
      rws.last_known_release_precision,
      rws.last_known_release_date,
      rws.last_known_release_year,
      rws.last_seen_state,
      rws.last_hltb_refresh_at,
      rws.last_metacritic_refresh_at,
      rws.last_notified_release_day
    FROM games g
    LEFT JOIN release_watch_state rws
      ON rws.igdb_game_id = g.igdb_game_id AND rws.platform_igdb_id = g.platform_igdb_id
    WHERE (g.payload->>'listType') IN ('collection', 'wishlist')
      AND COALESCE(rws.next_check_at, NOW()) <= NOW()
    ORDER BY COALESCE(rws.next_check_at, NOW()) ASC
    LIMIT $1
    `,
    [config.releaseMonitorBatchSize]
  );
  stats.dueGames = dueRows.rows.length;

  if (dueRows.rows.length === 0) {
    emitRunSummary(stats);
    return;
  }

  for (const row of dueRows.rows) {
    try {
      const queued = await enqueueReleaseMonitorGameJob(pool, row);
      if (queued) {
        stats.processedWithLock += 1;
      } else {
        stats.lockSkipped += 1;
      }
    } catch (error) {
      stats.gameFailures += 1;
      if (config.releaseMonitorDebugLogs) {
        console.warn('[release-monitor] lock_or_process_failed', {
          igdbGameId: row.igdb_game_id,
          platformIgdbId: row.platform_igdb_id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  emitRunSummary(stats);
}

function buildReleaseMonitorGameJobPayload(
  row: DueGameRow,
  forceOverrides?: {
    hltb: boolean;
    review: boolean;
    respectRecency?: boolean;
    respectStaleness?: boolean;
  }
): Record<string, unknown> {
  return {
    igdb_game_id: row.igdb_game_id,
    platform_igdb_id: row.platform_igdb_id,
    payload: row.payload ?? {},
    watch_exists: row.watch_exists,
    last_known_release_marker: row.last_known_release_marker,
    last_known_release_precision: row.last_known_release_precision,
    last_known_release_date: row.last_known_release_date,
    last_known_release_year: row.last_known_release_year,
    last_seen_state: row.last_seen_state,
    last_hltb_refresh_at: row.last_hltb_refresh_at,
    last_metacritic_refresh_at: row.last_metacritic_refresh_at,
    last_notified_release_day: row.last_notified_release_day,
    force_hltb: forceOverrides?.hltb === true,
    force_review: forceOverrides?.review === true,
    respect_recency: forceOverrides?.respectRecency ?? true,
    respect_staleness: forceOverrides?.respectStaleness ?? false,
    bypass_cache: forceOverrides?.hltb === true || forceOverrides?.review === true,
  };
}

interface ForcedRefreshDueResult {
  hltbDue: boolean;
  reviewDue: boolean;
  reviewProvider: 'metacritic' | 'mobygames' | null;
}

// Mirrors the due-check in processGameRow (hltbDue/reviewDue), but evaluates against the
// row's pre-refetch release_watch_state columns instead of a freshly refetched IGDB release
// date, so it can run cheaply at enqueue time across the whole candidate pool. This is an
// approximation: a game whose IGDB release date changes between this scan and the worker's
// own fresh refetch could be excluded here even though the worker would find it due.
function evaluateForcedRefreshDue(
  row: DueGameRow,
  force: { hltb: boolean; review: boolean },
  options: { respectRecency: boolean; respectStaleness: boolean },
  now: Date
): ForcedRefreshDueResult {
  const payload = row.payload ?? {};
  const releaseBefore = deriveReleaseInfo({
    marker: stringOrNull(row.last_known_release_marker),
    precision: normalizeReleasePrecision(row.last_known_release_precision),
    releaseDate: stringOrNull(row.last_known_release_date) ?? stringOrNull(payload['releaseDate']),
    releaseYear: integerOrNull(row.last_known_release_year ?? payload['releaseYear']),
  });

  const hltbEligible = isWithinPastYears(releaseBefore, now, config.hltbPeriodicRefreshYears);
  const metacriticEligible = isWithinPastYears(
    releaseBefore,
    now,
    config.metacriticPeriodicRefreshYears
  );

  const hltbDue = force.hltb
    ? !isHltbLockUnpinned(payload) &&
      (!options.respectRecency || hltbEligible || needsHltbFetchedAt(payload)) &&
      (!options.respectStaleness || isHltbRefreshDue(row.last_hltb_refresh_at, payload, now))
    : false;
  const reviewDue = force.review
    ? !isReviewLockUnpinned(payload) &&
      (!options.respectRecency || metacriticEligible || needsReviewFetchedAt(payload)) &&
      (!options.respectStaleness || isReviewRefreshDue(row.last_metacritic_refresh_at, now))
    : false;

  const reviewProvider = reviewDue
    ? resolveRefreshMobygamesGameId(payload) !== null
      ? 'mobygames'
      : 'metacritic'
    : null;

  return { hltbDue, reviewDue, reviewProvider };
}

async function enqueueReleaseMonitorGameJob(pool: Pool, row: DueGameRow): Promise<boolean> {
  /* node:coverage disable */
  const jobs = new BackgroundJobRepository(pool);
  const dedupeKey = `release-monitor:${row.igdb_game_id}:${String(row.platform_igdb_id)}`;
  const payload = buildReleaseMonitorGameJobPayload(row);
  const queued = await jobs.enqueue({
    jobType: 'release_monitor_game',
    dedupeKey,
    payload,
    priority: 80,
    maxAttempts: 5,
  });
  return !queued.deduped;
  /* node:coverage enable */
}

async function queryAllEligibleGamesForForcedRefresh(pool: Pool): Promise<DueGameRow[]> {
  const result = await pool.query<DueGameRow>(
    `
    SELECT
      g.igdb_game_id,
      g.platform_igdb_id,
      g.payload,
      (rws.igdb_game_id IS NOT NULL) AS watch_exists,
      rws.last_known_release_marker,
      rws.last_known_release_precision,
      rws.last_known_release_date,
      rws.last_known_release_year,
      rws.last_seen_state,
      rws.last_hltb_refresh_at,
      rws.last_metacritic_refresh_at,
      rws.last_notified_release_day
    FROM games g
    LEFT JOIN release_watch_state rws
      ON rws.igdb_game_id = g.igdb_game_id AND rws.platform_igdb_id = g.platform_igdb_id
    WHERE (g.payload->>'listType') IN ('collection', 'wishlist')
    ORDER BY g.igdb_game_id ASC, g.platform_igdb_id ASC
    LIMIT $1
    `,
    [config.adminForcedRefreshMaxGames]
  );
  return result.rows;
}

const FORCED_REFRESH_ENQUEUE_CONCURRENCY = 5;

export interface ForcedRefreshDataTypeStats {
  scanned: number;
  enqueued: number;
  deduped: number;
}

export interface ForcedRefreshResult {
  hltb: ForcedRefreshDataTypeStats;
  metacritic: ForcedRefreshDataTypeStats;
  mobygames: ForcedRefreshDataTypeStats;
  // Job-level counts: one release_monitor_game job can satisfy both hltb and review for a
  // row, so this is the union of due rows rather than a sum of the per-provider buckets.
  job: ForcedRefreshDataTypeStats;
}

function newForcedRefreshDataTypeStats(): ForcedRefreshDataTypeStats {
  return { scanned: 0, enqueued: 0, deduped: 0 };
}

export async function enqueueForcedReleaseMonitorRefreshJobs(
  pool: Pool,
  force: { hltb: boolean; review: boolean },
  options?: { respectRecency?: boolean; respectStaleness?: boolean }
): Promise<ForcedRefreshResult> {
  const jobs = new BackgroundJobRepository(pool);
  const rows = await queryAllEligibleGamesForForcedRefresh(pool);
  const respectRecency = options?.respectRecency ?? true;
  const respectStaleness = options?.respectStaleness ?? false;
  const forceSuffix = `${force.hltb ? '1' : '0'}${force.review ? '1' : '0'}${respectRecency ? '1' : '0'}${respectStaleness ? '1' : '0'}`;
  const now = new Date();

  const result: ForcedRefreshResult = {
    hltb: newForcedRefreshDataTypeStats(),
    metacritic: newForcedRefreshDataTypeStats(),
    mobygames: newForcedRefreshDataTypeStats(),
    job: newForcedRefreshDataTypeStats(),
  };

  const dueByRow = rows.map((row) =>
    evaluateForcedRefreshDue(row, force, { respectRecency, respectStaleness }, now)
  );

  if (force.hltb) {
    result.hltb.scanned = rows.length;
  }
  if (force.review) {
    result.metacritic.scanned = rows.length;
    result.mobygames.scanned = rows.length;
  }
  if (force.hltb || force.review) {
    result.job.scanned = rows.length;
  }

  const enqueueTasks: Array<{
    row: DueGameRow;
    due: ForcedRefreshDueResult;
    task: () => Promise<{ deduped: boolean }>;
  }> = [];

  rows.forEach((row, index) => {
    const due = dueByRow[index];
    if (!(due.hltbDue || due.reviewDue)) {
      return;
    }
    const dedupeKey = `release-monitor:forced:${forceSuffix}:${row.igdb_game_id}:${String(row.platform_igdb_id)}`;
    const payload = buildReleaseMonitorGameJobPayload(row, {
      ...force,
      respectRecency,
      respectStaleness,
    });
    enqueueTasks.push({
      row,
      due,
      task: () =>
        jobs.enqueue({
          jobType: 'release_monitor_game',
          dedupeKey,
          payload,
          priority: 80,
          maxAttempts: 5,
        }),
    });
  });

  const enqueueResults = await runWithConcurrencyLimit(
    enqueueTasks.map((entry) => entry.task),
    FORCED_REFRESH_ENQUEUE_CONCURRENCY
  );

  enqueueResults.forEach((enqueueResult, index) => {
    const { due } = enqueueTasks[index];
    if (enqueueResult.deduped) {
      result.job.deduped += 1;
    } else {
      result.job.enqueued += 1;
    }
    if (due.hltbDue) {
      if (enqueueResult.deduped) {
        result.hltb.deduped += 1;
      } else {
        result.hltb.enqueued += 1;
      }
    }
    if (due.reviewDue && due.reviewProvider) {
      const bucket = result[due.reviewProvider];
      if (enqueueResult.deduped) {
        bucket.deduped += 1;
      } else {
        bucket.enqueued += 1;
      }
    }
  });

  return result;
}

function parseDueGameRowFromPayload(payload: Record<string, unknown>): DueGameRow | null {
  /* node:coverage disable */
  const igdbGameId = stringOrNull(payload['igdb_game_id']);
  const platformIgdbId = integerOrNull(payload['platform_igdb_id']);
  if (igdbGameId === null || platformIgdbId === null) {
    return null;
  }

  const rowPayloadRaw = payload['payload'];
  const rowPayload =
    rowPayloadRaw && typeof rowPayloadRaw === 'object' && !Array.isArray(rowPayloadRaw)
      ? (rowPayloadRaw as Record<string, unknown>)
      : null;

  return {
    igdb_game_id: igdbGameId,
    platform_igdb_id: platformIgdbId,
    payload: rowPayload,
    watch_exists: payload['watch_exists'] === true,
    last_known_release_marker: stringOrNull(payload['last_known_release_marker']),
    last_known_release_precision: stringOrNull(payload['last_known_release_precision']),
    last_known_release_date: stringOrNull(payload['last_known_release_date']),
    last_known_release_year: integerOrNull(payload['last_known_release_year']),
    last_seen_state: stringOrNull(payload['last_seen_state']),
    last_hltb_refresh_at: stringOrNull(payload['last_hltb_refresh_at']),
    last_metacritic_refresh_at: stringOrNull(payload['last_metacritic_refresh_at']),
    last_notified_release_day: stringOrNull(payload['last_notified_release_day']),
    force_hltb: payload['force_hltb'] === true,
    force_review: payload['force_review'] === true,
    respect_recency: payload['respect_recency'] !== false,
    respect_staleness: payload['respect_staleness'] === true,
    bypass_cache: payload['bypass_cache'] === true,
  };
  /* node:coverage enable */
}

async function processQueuedReleaseMonitorGame(
  pool: Pool,
  payload: Record<string, unknown>
): Promise<void> {
  /* node:coverage disable */
  const row = parseDueGameRowFromPayload(payload);
  if (!row) {
    throw new Error('Invalid release monitor game payload.');
  }

  const stats = createMonitorRunStats();
  const queuedContext = await getQueuedGameContext(pool);
  const preferences = queuedContext.preferences;
  const activeTokenSet = queuedContext.activeTokenSet;
  stats.activeTokensAtStart = activeTokenSet.size;

  const locked = await withGameLock(pool, row.igdb_game_id, row.platform_igdb_id, async () => {
    await processGameRow(pool, row, preferences, activeTokenSet, stats);
  });
  if (!locked && config.releaseMonitorDebugLogs) {
    console.info('[release-monitor] queued_game_lock_skipped', {
      igdbGameId: row.igdb_game_id,
      platformIgdbId: row.platform_igdb_id,
    });
  }
  /* node:coverage enable */
}

async function getQueuedGameContext(pool: Pool): Promise<QueuedGameContextCacheEntry> {
  const nowMs = Date.now();
  const cached = queuedGameContextCache.get(pool);
  if (cached && nowMs - cached.loadedAtMs <= QUEUED_GAME_CONTEXT_CACHE_TTL_MS) {
    return cached;
  }

  const inflight = queuedGameContextInflight.get(pool);
  if (inflight) {
    return inflight;
  }

  const loader = (async () => {
    const preferences = await readNotificationPreferences(pool);
    const activeTokenSet = await loadActiveTokenSet(pool);
    const entry: QueuedGameContextCacheEntry = {
      loadedAtMs: Date.now(),
      preferences,
      activeTokenSet,
    };
    queuedGameContextCache.set(pool, entry);
    return entry;
  })().finally(() => {
    queuedGameContextInflight.delete(pool);
  });

  queuedGameContextInflight.set(pool, loader);
  return loader;
}

function clearQueuedGameContextCache(): void {
  queuedGameContextCache = new WeakMap<Pool, QueuedGameContextCacheEntry>();
  queuedGameContextInflight = new WeakMap<Pool, Promise<QueuedGameContextCacheEntry>>();
}
/* node:coverage enable */

async function processGameRow(
  pool: Pool,
  row: DueGameRow,
  preferences: NotificationPreferences,
  activeTokenSet: Set<string>,
  stats: MonitorRunStats
): Promise<void> {
  const now = new Date();
  const nowIso = now.toISOString();
  const originalPayload = row.payload ?? {};
  const isBootstrap = !row.watch_exists;
  let mergedPayload = originalPayload;
  const title = stringOrFallback(originalPayload['title'], 'Unknown title');
  const platformName = stringOrNull(originalPayload['platform']);
  const platformIgdbId = row.platform_igdb_id;
  const releaseBefore = deriveReleaseInfo({
    marker: stringOrNull(row.last_known_release_marker),
    precision: normalizeReleasePrecision(row.last_known_release_precision),
    releaseDate:
      stringOrNull(row.last_known_release_date) ?? stringOrNull(originalPayload['releaseDate']),
    releaseYear: integerOrNull(row.last_known_release_year ?? originalPayload['releaseYear']),
  });

  let lastHltbRefreshAt = row.last_hltb_refresh_at;
  let lastMetacriticRefreshAt = row.last_metacritic_refresh_at;

  try {
    if (!isBootstrap) {
      stats.igdbRefreshAttempts += 1;
      const refreshed = await fetchGameById(row.igdb_game_id);
      if (refreshed) {
        stats.igdbRefreshSuccesses += 1;
        mergedPayload = mergePayloadForRefresh(originalPayload, refreshed);
      } else if (config.releaseMonitorDebugLogs) {
        console.debug('[release-monitor] igdb_refresh_empty', {
          igdbGameId: row.igdb_game_id,
          platformIgdbId,
          title,
        });
      }
    }

    const resolvedPlatformRelease = resolvePlatformReleaseFromDates(
      mergedPayload['releaseDates'],
      platformIgdbId
    );
    if (resolvedPlatformRelease !== null) {
      mergedPayload = {
        ...mergedPayload,
        releaseMarker: resolvedPlatformRelease.releaseMarker,
        releasePrecision: resolvedPlatformRelease.releasePrecision,
      };
    }

    const releaseAfter = deriveReleaseInfo({
      marker: stringOrNull(mergedPayload['releaseMarker']),
      precision: normalizeReleasePrecision(stringOrNull(mergedPayload['releasePrecision'])),
      releaseDate: stringOrNull(mergedPayload['releaseDate']),
      releaseYear: integerOrNull(mergedPayload['releaseYear']),
    });
    const releaseStateAfter = deriveReleaseState(releaseAfter, now);
    const releaseStateBefore =
      normalizeReleaseState(row.last_seen_state) ?? deriveReleaseState(releaseBefore, now);
    const hltbEligible = isWithinPastYears(releaseAfter, now, config.hltbPeriodicRefreshYears);
    const metacriticEligible = isWithinPastYears(
      releaseAfter,
      now,
      config.metacriticPeriodicRefreshYears
    );
    const hasExistingHltb = hasHltbValues(mergedPayload);
    const hasExistingMetacritic = hasMetacriticValues(mergedPayload);

    if (isBootstrap && hasExistingHltb && hltbEligible) {
      // Seed periodic timer from existing library metadata to avoid immediate re-scrape flood.
      lastHltbRefreshAt = nowIso;
    }
    if (isBootstrap && hasExistingMetacritic && metacriticEligible) {
      // Seed periodic timer from existing library metadata to avoid immediate re-scrape flood.
      lastMetacriticRefreshAt = nowIso;
    }

    // A game showing HLTB times or a review score without a known read date is refreshed
    // whatever its release age, so it can get an "Updated" date, but only when it has a saved
    // match to read (a saved search query alone doesn't count, even locked). The usual cadence
    // still applies: a saved match the search no longer returns is retried once a cadence
    // period, keeping its values. Once dated, only the release-age window keeps it refreshing.
    const hltbRefreshEligible = hltbEligible || needsHltbFetchedAt(mergedPayload);
    const reviewRefreshEligible = metacriticEligible || needsReviewFetchedAt(mergedPayload);
    // Outside the release-age window only the game's saved match may be read, even on a forced
    // refresh: a title search's top result for an old game is often another game with the same
    // name. A game with nothing saved falls back to the search (only a forced refresh gets here).
    const pinHltbToSavedMatch = !hltbEligible;
    const pinReviewToSavedMatch = !metacriticEligible;

    // Forced refresh always bypasses the bootstrap check; recency and staleness are each
    // bypassed only when the corresponding respect_* flag is explicitly turned off.
    // A locked match with nothing saved to pin it is never refreshed: the search's top result
    // could replace what the user chose.
    const hltbDue =
      !isHltbLockUnpinned(mergedPayload) &&
      (row.force_hltb === true
        ? (row.respect_recency === false || hltbRefreshEligible) &&
          (row.respect_staleness !== true ||
            isHltbRefreshDue(lastHltbRefreshAt, mergedPayload, now))
        : !isBootstrap &&
          hltbRefreshEligible &&
          isHltbRefreshDue(lastHltbRefreshAt, mergedPayload, now));
    const reviewDue =
      !isReviewLockUnpinned(mergedPayload) &&
      (row.force_review === true
        ? (row.respect_recency === false || reviewRefreshEligible) &&
          (row.respect_staleness !== true || isReviewRefreshDue(lastMetacriticRefreshAt, now))
        : !isBootstrap &&
          reviewRefreshEligible &&
          isReviewRefreshDue(lastMetacriticRefreshAt, now));

    if (hltbDue) {
      stats.hltbRefreshAttempts += 1;
      const hltbRefreshQuery = resolveHltbRefreshQuery(mergedPayload, title, platformName, {
        pinToSavedMatch: pinHltbToSavedMatch,
      });
      const refreshedHltb = await fetchHltbPayload({
        ...hltbRefreshQuery,
        forceFresh: row.bypass_cache === true,
      });

      if (refreshedHltb.ok) {
        // A match without times is no data: keep what the game has rather than blank it.
        if (refreshedHltb.value && hasPositiveHltbValues(refreshedHltb.value)) {
          stats.hltbRefreshSuccesses += 1;
          mergedPayload = {
            ...mergedPayload,
            hltbMainHours: finiteNumberOrNull(refreshedHltb.value.hltbMainHours),
            hltbMainExtraHours: finiteNumberOrNull(refreshedHltb.value.hltbMainExtraHours),
            hltbCompletionistHours: finiteNumberOrNull(refreshedHltb.value.hltbCompletionistHours),
            hltbFetchedAt: refreshedHltb.value.fetchedAt ?? nowIso,
          };
        }
        // Advance cadence on a definitive response (match or clean no-match), not
        // just an attempt, so a transport failure keeps retrying instead of going
        // quiet for a full cadence period while a title with no match is skipped.
        lastHltbRefreshAt = nowIso;
      } else {
        stats.hltbRefreshTransportFailures += 1;
      }
    }

    if (reviewDue) {
      stats.reviewRefreshAttempts += 1;
      const reviewRefreshQuery = resolveReviewRefreshQuery(
        mergedPayload,
        title,
        platformName,
        platformIgdbId,
        { pinToSavedMatch: pinReviewToSavedMatch }
      );
      const refreshedReview = await fetchReviewPayload({
        ...reviewRefreshQuery,
        forceFresh: row.bypass_cache === true,
      });

      if (refreshedReview.ok) {
        // A match without a score is no data: keep the game's score rather than blank it.
        if (refreshedReview.value && hasRefreshedReviewScore(refreshedReview.value)) {
          stats.reviewRefreshSuccesses += 1;
          const merged = mergeReviewRefreshPayload(mergedPayload, refreshedReview.value);
          // Date the score only when it came from this refresh: a score from another source
          // is kept as-is by the merge, and must not look freshly read.
          mergedPayload =
            stringOrNull(merged['reviewSource']) === refreshedReview.value.source
              ? { ...merged, reviewFetchedAt: refreshedReview.value.fetchedAt ?? nowIso }
              : merged;
        }
        // Advance cadence on a definitive response (match or clean no-match), not
        // just an attempt, so a transport failure keeps retrying instead of going
        // quiet for a full cadence period while a title with no match is skipped.
        lastMetacriticRefreshAt = nowIso;
      } else {
        stats.reviewRefreshTransportFailures += 1;
      }
    }

    const payloadPatch = buildPayloadPatch(originalPayload, mergedPayload);
    if (Object.keys(payloadPatch).length > 0) {
      await applyGamePayloadPatch(pool, row.igdb_game_id, platformIgdbId, payloadPatch);
    }

    const releaseEvents = isBootstrap
      ? []
      : buildReleaseEvents({
          igdbGameId: row.igdb_game_id,
          platformIgdbId,
          title: stringOrFallback(mergedPayload['title'], title),
          releaseBefore,
          releaseAfter,
          now,
        });

    const sentEventTypes = new Set<ReleaseEventType>();
    const lastNotifiedReleaseDay = normalizeDateString(row.last_notified_release_day);

    for (const event of releaseEvents) {
      stats.eventsConsidered += 1;

      if (!isEventEnabled(preferences, event.type)) {
        stats.eventsDisabled += 1;
        continue;
      }

      const shouldSkipReleaseDay =
        event.type === 'release_day' &&
        lastNotifiedReleaseDay === normalizeDateString(event.releaseMarker);
      if (shouldSkipReleaseDay) {
        stats.eventsReleaseDayAlreadyNotified += 1;
        continue;
      }

      if (activeTokenSet.size === 0) {
        stats.eventsSkippedNoTokens += 1;
        continue;
      }

      const reserved = await reserveNotificationLog(pool, event, row.igdb_game_id, platformIgdbId);
      if (!reserved) {
        stats.eventsSkippedDuplicate += 1;
        continue;
      }
      stats.eventsReserved += 1;

      stats.sendAttempts += 1;

      const sendResult = await sendFcmMulticast([...activeTokenSet], {
        title: event.title,
        body: event.body,
        data: {
          eventType: event.type,
          eventKey: event.eventKey,
          igdbGameId: row.igdb_game_id,
          platformIgdbId: String(platformIgdbId),
          releaseDate: event.releaseMarker ?? '',
          route: '/tabs/wishlist',
        },
      });
      stats.sendBatchSuccess += sendResult.successCount;
      stats.sendBatchFailure += sendResult.failureCount;

      if (sendResult.successCount <= 0) {
        await releaseNotificationLogReservation(pool, event.eventKey);
        stats.sendNoSuccessReservationsReleased += 1;
        continue;
      }

      sentEventTypes.add(event.type);
      stats.eventsSent += 1;

      await finalizeNotificationLog(pool, event, event.eventKey, sendResult.successCount);

      if (sendResult.invalidTokens.length > 0) {
        sendResult.invalidTokens.forEach((token) => {
          activeTokenSet.delete(token);
        });
        stats.invalidTokensDeactivated += sendResult.invalidTokens.length;
        await pool.query(
          `
          UPDATE fcm_tokens
          SET is_active = FALSE, updated_at = NOW()
          WHERE token = ANY($1::text[])
          `,
          [sendResult.invalidTokens]
        );
      }
    }

    // Schedule from the refreshed payload: a game dated just now falls back to the
    // release-age window instead of coming back for another catch-up.
    const nextCheckAt = computeNextCheckAt(
      releaseAfter,
      now,
      hltbEligible || needsHltbFetchedAt(mergedPayload),
      lastHltbRefreshAt,
      metacriticEligible || needsReviewFetchedAt(mergedPayload),
      lastMetacriticRefreshAt
    );
    await upsertWatchState(pool, {
      igdbGameId: row.igdb_game_id,
      platformIgdbId,
      release: releaseAfter,
      releaseState: releaseStateAfter,
      lastIgdbRefreshAt: isBootstrap ? null : nowIso,
      lastHltbRefreshAt,
      lastMetacriticRefreshAt,
      nextCheckAt,
      sentEventTypes,
      releaseBefore,
      releaseStateBefore,
    });
  } catch (error) {
    stats.gameFailures += 1;
    const nextCheckAt = new Date(Date.now() + ONE_DAY_MS).toISOString();
    try {
      await pool.query(
        `
        INSERT INTO release_watch_state (
          igdb_game_id,
          platform_igdb_id,
          last_known_release_marker,
          last_known_release_precision,
          last_known_release_date,
          last_known_release_year,
          last_seen_state,
          next_check_at,
          last_error,
          updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $9, NOW())
        ON CONFLICT (igdb_game_id, platform_igdb_id)
        DO UPDATE SET
          next_check_at = EXCLUDED.next_check_at,
          last_error = EXCLUDED.last_error,
          updated_at = NOW()
        `,
        [
          row.igdb_game_id,
          row.platform_igdb_id,
          releaseBefore.marker,
          releaseBefore.precision,
          releaseBefore.date,
          releaseBefore.year,
          normalizeReleaseState(row.last_seen_state) ?? 'unknown',
          nextCheckAt,
          error instanceof Error ? error.message : String(error),
        ]
      );
    } catch (persistenceError) {
      console.warn('[release-monitor] failure_state_persist_failed', {
        igdbGameId: row.igdb_game_id,
        platformIgdbId: row.platform_igdb_id,
        error:
          persistenceError instanceof Error ? persistenceError.message : String(persistenceError),
      });
    }
    if (config.releaseMonitorDebugLogs) {
      console.warn('[release-monitor] game_failed', {
        igdbGameId: row.igdb_game_id,
        platformIgdbId: row.platform_igdb_id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

async function fetchGameById(igdbGameId: string): Promise<Record<string, unknown> | null> {
  const response = await fetchMetadataPathFromWorker(`/v1/games/${encodeURIComponent(igdbGameId)}`);
  if (!response.ok) {
    return null;
  }

  const payload = (await response.json()) as { item?: unknown };
  return isRecord(payload.item) ? payload.item : null;
}

interface RefreshQueryOptions {
  /** Read only the game's saved match, as for a locked match, even when it isn't locked. */
  pinToSavedMatch?: boolean;
}

function resolveHltbRefreshQuery(
  payload: Record<string, unknown>,
  fallbackTitle: string,
  fallbackPlatform: string | null,
  options: RefreshQueryOptions = {}
): {
  title: string;
  releaseYear: number | null;
  platform: string | null;
  preferredHltbGameId: number | null;
  preferredHltbUrl: string | null;
} {
  const title =
    stringOrNull(payload['hltbMatchQueryTitle']) ??
    stringOrFallback(payload['title'], fallbackTitle);
  const releaseYear =
    integerOrNull(payload['hltbMatchQueryReleaseYear']) ?? integerOrNull(payload['releaseYear']);
  const platform =
    stringOrNull(payload['hltbMatchQueryPlatform']) ??
    stringOrNull(payload['platform']) ??
    fallbackPlatform;
  // A match the user locked (or one pinned by the caller) is refreshed by its saved HLTB
  // identity, never replaced by the search's top result.
  const pinned =
    options.pinToSavedMatch === true || isProviderMatchLocked(payload, 'hltbMatchLocked');
  const savedGameId = integerOrNull(payload['hltbMatchGameId']);
  const preferredHltbGameId =
    pinned && typeof savedGameId === 'number' && savedGameId > 0 ? savedGameId : null;
  const preferredHltbUrl = pinned ? stringOrNull(payload['hltbMatchUrl']) : null;

  return { title, releaseYear, platform, preferredHltbGameId, preferredHltbUrl };
}

function resolveReviewRefreshQuery(
  payload: Record<string, unknown>,
  fallbackTitle: string,
  fallbackPlatform: string | null,
  fallbackPlatformIgdbId: number,
  options: RefreshQueryOptions = {}
): {
  title: string;
  releaseYear: number | null;
  platform: string | null;
  platformIgdbId: number;
  reviewMatchMobygamesGameId: number | null;
  preferredReviewUrl: string | null;
} {
  const title =
    stringOrNull(payload['reviewMatchQueryTitle']) ??
    stringOrFallback(payload['title'], fallbackTitle);
  const releaseYear =
    integerOrNull(payload['reviewMatchQueryReleaseYear']) ?? integerOrNull(payload['releaseYear']);
  const platform =
    stringOrNull(payload['reviewMatchQueryPlatform']) ??
    stringOrNull(payload['platform']) ??
    fallbackPlatform;
  const rawPlatformIgdbId = integerOrNull(payload['reviewMatchPlatformIgdbId']);
  const platformIgdbId =
    typeof rawPlatformIgdbId === 'number' && rawPlatformIgdbId > 0
      ? rawPlatformIgdbId
      : fallbackPlatformIgdbId;
  const pinned =
    options.pinToSavedMatch === true || isProviderMatchLocked(payload, 'reviewMatchLocked');
  const preferredReviewUrl = pinned ? resolveSavedMetacriticUrl(payload) : null;

  return {
    title,
    releaseYear,
    platform,
    platformIgdbId,
    reviewMatchMobygamesGameId: resolveRefreshMobygamesGameId(payload),
    preferredReviewUrl,
  };
}

/**
 * The Metacritic page a Metacritic (or unknown-source) score was read from, if saved. Only a
 * metacritic.com URL counts: a legacy reviewUrl from another site could never match.
 */
function resolveSavedMetacriticUrl(payload: Record<string, unknown>): string | null {
  const reviewSource = stringOrNull(payload['reviewSource']);
  if (reviewSource !== null && reviewSource !== 'metacritic') {
    return null;
  }
  return (
    [stringOrNull(payload['reviewUrl']), stringOrNull(payload['metacriticUrl'])].find(
      (url): url is string => url !== null && METACRITIC_PAGE_URL_PATTERN.test(url)
    ) ?? null
  );
}

const METACRITIC_PAGE_URL_PATTERN = /^(?:https?:)?\/\/(?:www\.)?metacritic\.com\//i;

/**
 * The MobyGames game a review refresh reads: the saved match override, else the game a
 * MobyGames score came from (so a MobyGames score isn't looked up on Metacritic).
 */
function resolveRefreshMobygamesGameId(payload: Record<string, unknown>): number | null {
  const override = integerOrNull(payload['reviewMatchMobygamesGameId']);
  if (typeof override === 'number' && override > 0) {
    return override;
  }
  if (stringOrNull(payload['reviewSource']) !== 'mobygames') {
    return null;
  }
  const scored = integerOrNull(payload['mobygamesGameId']);
  return typeof scored === 'number' && scored > 0 ? scored : null;
}

interface HltbApiItem {
  hltbMainHours?: unknown;
  hltbMainExtraHours?: unknown;
  hltbCompletionistHours?: unknown;
}

interface HltbApiResponse {
  item?: HltbApiItem | null;
  candidates?: Array<
    HltbApiItem & { hltbGameId?: unknown; gameId?: unknown; hltbUrl?: unknown; url?: unknown }
  > | null;
}

interface MetacriticApiItem {
  metacriticScore?: unknown;
  metacriticUrl?: unknown;
}

interface MetacriticApiResponse {
  item?: MetacriticApiItem | null;
  candidates?: MetacriticApiItem[] | null;
}

interface MobyGamesApiResponse {
  games?: Array<{
    game_id?: unknown;
    moby_url?: unknown;
    critic_score?: unknown;
    moby_score?: unknown;
  }> | null;
}

/** HLTB times from a refresh, with when HLTB was read (the cache entry's date). */
type RefreshedHltbPayload = HltbApiItem & { fetchedAt: string | null };

type RefreshedReviewPayload =
  | {
      source: 'metacritic';
      metacriticScore: number | null;
      metacriticUrl: string | null;
      fetchedAt?: string | null;
    }
  | {
      source: 'mobygames';
      mobygamesGameId: number | null;
      mobyScore: number | null;
      reviewScore: number | null;
      reviewUrl: string | null;
      fetchedAt?: string | null;
    };

const FORCE_REFRESH_HEADER_NAME = 'X-GameShelf-Force-Refresh';

function forceFreshHeaders(forceFresh?: boolean): Record<string, string> | undefined {
  if (!forceFresh) {
    return undefined;
  }

  const headers: Record<string, string> = { [FORCE_REFRESH_HEADER_NAME]: '1' };
  const apiToken = config.apiToken.trim();
  if (apiToken.length > 0) {
    headers['Authorization'] = `Bearer ${apiToken}`;
  } else {
    const clientWriteToken = config.clientWriteTokens[0]?.trim();
    if (clientWriteToken) {
      headers[CLIENT_WRITE_TOKEN_HEADER_NAME] = clientWriteToken;
    }
  }
  return headers;
}

async function fetchHltbPayload(params: {
  title: string;
  releaseYear: number | null;
  platform: string | null;
  preferredHltbGameId?: number | null;
  preferredHltbUrl?: string | null;
  forceFresh?: boolean;
}): Promise<FetchJsonResult<RefreshedHltbPayload>> {
  if (params.title.trim().length < 2) {
    return { ok: true, value: null };
  }

  const preferredHltbGameId = params.preferredHltbGameId ?? null;
  const preferredHltbUrl = params.preferredHltbUrl ?? null;
  const url = buildLocalApiUrl(config.recommendationsEnrichApiBaseUrl, '/v1/hltb/search', {
    q: params.title,
    releaseYear: params.releaseYear ?? undefined,
    platform: params.platform ?? undefined,
    preferredHltbGameId: preferredHltbGameId ?? undefined,
    preferredHltbUrl: preferredHltbUrl ?? undefined,
  });
  const result = await fetchLocalApiJson<HltbApiResponse>(
    url,
    config.recommendationsDiscoveryEnrichRequestTimeoutMs,
    forceFreshHeaders(params.forceFresh)
  );
  if (!result.ok) {
    return { ok: false, value: null };
  }

  const fetchedAt = readFetchedAt(result.value);
  if (preferredHltbGameId !== null || preferredHltbUrl !== null) {
    const normalizedPreferredUrl = normalizeHltbUrl(preferredHltbUrl);
    // Locked match: only the saved HLTB game counts. If the search no longer returns it,
    // treat it as no match rather than taking another game's times.
    const preferred =
      (result.value?.candidates ?? []).find(
        (candidate) =>
          (preferredHltbGameId !== null &&
            integerOrNull(candidate.hltbGameId ?? candidate.gameId) === preferredHltbGameId) ||
          (normalizedPreferredUrl !== null &&
            normalizeHltbUrl(candidate.hltbUrl ?? candidate.url) === normalizedPreferredUrl)
      ) ?? null;
    return {
      ok: true,
      value:
        preferred && hasPositiveHltbValues(preferred)
          ? {
              hltbMainHours: preferred.hltbMainHours,
              hltbMainExtraHours: preferred.hltbMainExtraHours,
              hltbCompletionistHours: preferred.hltbCompletionistHours,
              fetchedAt,
            }
          : null,
    };
  }

  const item = result.value?.item ?? null;
  return { ok: true, value: item ? { ...item, fetchedAt } : null };
}

/** Compares provider URLs loosely: scheme-relative, trailing slash and case don't matter. */
function normalizeComparableUrl(value: unknown): string | null {
  const raw = stringOrNull(value);
  if (raw === null) {
    return null;
  }
  const withScheme = raw.startsWith('//') ? `https:${raw}` : raw;
  return withScheme
    .replace(/^http:/i, 'https:')
    .replace(/\/+$/, '')
    .toLowerCase();
}

async function fetchMetacriticPayload(params: {
  title: string;
  releaseYear: number | null;
  platform: string | null;
  platformIgdbId: number;
  preferredReviewUrl?: string | null;
  forceFresh?: boolean;
}): Promise<FetchJsonResult<MetacriticApiItem & { fetchedAt: string | null }>> {
  if (params.title.trim().length < 2) {
    return { ok: true, value: null };
  }

  const url = buildLocalApiUrl(config.recommendationsEnrichApiBaseUrl, '/v1/metacritic/search', {
    q: params.title,
    releaseYear: params.releaseYear ?? undefined,
    platform: params.platform ?? undefined,
    platformIgdbId: params.platformIgdbId,
    includeCandidates: params.preferredReviewUrl ? 'true' : undefined,
  });
  const result = await fetchLocalApiJson<MetacriticApiResponse>(
    url,
    config.recommendationsDiscoveryEnrichRequestTimeoutMs,
    forceFreshHeaders(params.forceFresh)
  );
  if (!result.ok) {
    return { ok: false, value: null };
  }

  const fetchedAt = readFetchedAt(result.value);
  const preferredReviewUrl = normalizeComparableUrl(params.preferredReviewUrl);
  if (preferredReviewUrl !== null) {
    // Locked match: only the saved Metacritic page counts; otherwise treat it as no match.
    const preferred =
      [result.value?.item ?? null, ...(result.value?.candidates ?? [])].find(
        (entry) =>
          entry !== null && normalizeComparableUrl(entry.metacriticUrl) === preferredReviewUrl
      ) ?? null;
    return { ok: true, value: preferred ? { ...preferred, fetchedAt } : null };
  }

  const item = result.value?.item ?? null;
  return { ok: true, value: item ? { ...item, fetchedAt } : null };
}

async function fetchReviewPayload(params: {
  title: string;
  releaseYear: number | null;
  platform: string | null;
  platformIgdbId: number;
  reviewMatchMobygamesGameId: number | null;
  preferredReviewUrl?: string | null;
  forceFresh?: boolean;
}): Promise<FetchJsonResult<RefreshedReviewPayload>> {
  if (params.reviewMatchMobygamesGameId !== null) {
    const mobygames = await fetchMobygamesPayload({
      title: params.title,
      reviewMatchMobygamesGameId: params.reviewMatchMobygamesGameId,
      forceFresh: params.forceFresh,
    });
    if (!mobygames.ok) {
      return { ok: false, value: null };
    }
    if (!mobygames.value) {
      return { ok: true, value: null };
    }

    return {
      ok: true,
      value: {
        source: 'mobygames',
        mobygamesGameId: mobygames.value.mobygamesGameId,
        mobyScore: mobygames.value.mobyScore,
        reviewScore: mobygames.value.reviewScore,
        reviewUrl: mobygames.value.reviewUrl,
        fetchedAt: mobygames.value.fetchedAt,
      },
    };
  }

  const metacritic = await fetchMetacriticPayload({
    title: params.title,
    releaseYear: params.releaseYear,
    platform: params.platform,
    platformIgdbId: params.platformIgdbId,
    preferredReviewUrl: params.preferredReviewUrl,
    forceFresh: params.forceFresh,
  });
  if (!metacritic.ok) {
    return { ok: false, value: null };
  }
  if (!metacritic.value) {
    return { ok: true, value: null };
  }

  return {
    ok: true,
    value: {
      source: 'metacritic',
      metacriticScore: finiteNumberOrNull(metacritic.value.metacriticScore),
      metacriticUrl: stringOrNull(metacritic.value.metacriticUrl),
      fetchedAt: metacritic.value.fetchedAt,
    },
  };
}

async function fetchMobygamesPayload(params: {
  title: string;
  reviewMatchMobygamesGameId: number;
  forceFresh?: boolean;
}): Promise<
  FetchJsonResult<{
    mobygamesGameId: number | null;
    mobyScore: number | null;
    reviewScore: number | null;
    reviewUrl: string | null;
    fetchedAt: string | null;
  }>
> {
  if (params.title.trim().length < 2) {
    return { ok: true, value: null };
  }

  const url = buildLocalApiUrl(config.recommendationsEnrichApiBaseUrl, '/v1/mobygames/search', {
    q: params.title,
    id: params.reviewMatchMobygamesGameId,
    limit: 5,
    format: 'normal',
    include: 'game_id,moby_url,moby_score,critic_score',
  });
  const result = await fetchLocalApiJson<MobyGamesApiResponse>(
    url,
    config.recommendationsDiscoveryEnrichRequestTimeoutMs,
    forceFreshHeaders(params.forceFresh)
  );
  if (!result.ok) {
    return { ok: false, value: null };
  }

  const games = Array.isArray(result.value?.games) ? result.value.games : [];
  if (games.length === 0) {
    return { ok: true, value: null };
  }
  const matched = games.find(
    (entry) => integerOrNull(entry.game_id) === params.reviewMatchMobygamesGameId
  );
  if (!matched) {
    // Explicit override id was not returned by provider; treat this as no match
    // to avoid persisting data from an unrelated fallback result.
    return { ok: true, value: null };
  }

  const criticScore = normalizeReviewScore(finiteNumberFromNumberOrString(matched.critic_score));
  const mobyScore = normalizeRawMobyScore(finiteNumberFromNumberOrString(matched.moby_score));
  const reviewScore =
    criticScore ??
    normalizeReviewScore(
      mobyScore !== null && mobyScore > 0 && mobyScore <= 10 ? mobyScore * 10 : mobyScore
    );

  return {
    ok: true,
    value: {
      mobygamesGameId: integerOrNull(matched.game_id),
      mobyScore,
      reviewScore,
      reviewUrl: stringOrNull(matched.moby_url),
      fetchedAt: readFetchedAt(result.value),
    },
  };
}

function mergePayloadForRefresh(
  existing: Record<string, unknown>,
  refreshed: Record<string, unknown>
): Record<string, unknown> {
  return {
    ...existing,
    title: stringOrFallback(
      refreshed['title'],
      stringOrFallback(existing['title'], 'Unknown title')
    ),
    storyline: stringOrNull(refreshed['storyline']),
    summary: stringOrNull(refreshed['summary']),
    gameType: stringOrNull(refreshed['gameType']),
    similarGameIgdbIds: arrayOfStringsOrEmpty(refreshed['similarGameIgdbIds']),
    collections: arrayOfStringsOrEmpty(refreshed['collections']),
    developers: arrayOfStringsOrEmpty(refreshed['developers']),
    franchises: arrayOfStringsOrEmpty(refreshed['franchises']),
    genres: arrayOfStringsOrEmpty(refreshed['genres']),
    publishers: arrayOfStringsOrEmpty(refreshed['publishers']),
    releaseDates: arrayOfReleaseDatesOrEmpty(refreshed['releaseDates']),
    releaseDate: stringOrNull(refreshed['releaseDate']),
    releaseMarker:
      stringOrNull(refreshed['releaseMarker']) ?? stringOrNull(existing['releaseMarker']),
    releasePrecision:
      normalizeReleasePrecision(stringOrNull(refreshed['releasePrecision'])) ??
      normalizeReleasePrecision(stringOrNull(existing['releasePrecision'])),
    releaseYear: integerOrNull(refreshed['releaseYear']),
    updatedAt: new Date().toISOString(),
  };
}

export function resolvePlatformReleaseFromDates(
  value: unknown,
  platformIgdbId: number
): { releaseMarker: string | null; releasePrecision: ReleasePrecision } | null {
  const matches = arrayOfReleaseDatesOrEmpty(value).filter(
    (entry) => entry.platformIgdbId === platformIgdbId
  );

  if (matches.length === 0) {
    return null;
  }

  const bestMatch = matches.reduce((best, entry) => {
    return getReleasePrecisionRank(entry.precision) > getReleasePrecisionRank(best.precision)
      ? entry
      : best;
  });

  return {
    releaseMarker: bestMatch.marker,
    releasePrecision: bestMatch.precision,
  };
}

function mergeMetacriticRefreshPayload(
  existing: Record<string, unknown>,
  refreshed: {
    metacriticScore?: unknown;
    metacriticUrl?: unknown;
  }
): Record<string, unknown> {
  const normalizedMetacriticScore = finiteNumberOrNull(refreshed.metacriticScore);
  const nextPayload: Record<string, unknown> = {
    ...existing,
    metacriticScore: normalizedMetacriticScore,
    metacriticUrl: stringOrNull(refreshed.metacriticUrl),
  };

  const existingReviewSource = stringOrNull(existing['reviewSource']);
  const shouldOverwriteReview =
    existingReviewSource === null || existingReviewSource === 'metacritic';

  if (shouldOverwriteReview) {
    nextPayload['reviewScore'] = normalizedMetacriticScore;
    nextPayload['reviewUrl'] = stringOrNull(refreshed.metacriticUrl);
    nextPayload['reviewSource'] = 'metacritic';
  }

  return nextPayload;
}

function mergeMobygamesRefreshPayload(
  existing: Record<string, unknown>,
  refreshed: {
    mobygamesGameId: number | null;
    mobyScore: number | null;
    reviewScore: number | null;
    reviewUrl: string | null;
  }
): Record<string, unknown> {
  const nextPayload: Record<string, unknown> = {
    ...existing,
    mobygamesGameId: refreshed.mobygamesGameId,
    mobyScore: refreshed.mobyScore,
  };

  const existingReviewSource = stringOrNull(existing['reviewSource']);
  const shouldOverwriteReview =
    existingReviewSource === null || existingReviewSource === 'mobygames';

  if (shouldOverwriteReview) {
    nextPayload['reviewScore'] = refreshed.reviewScore;
    nextPayload['reviewUrl'] = refreshed.reviewUrl;
    nextPayload['reviewSource'] = 'mobygames';
  }

  return nextPayload;
}

function mergeReviewRefreshPayload(
  existing: Record<string, unknown>,
  refreshed: RefreshedReviewPayload
): Record<string, unknown> {
  if (refreshed.source === 'mobygames') {
    return mergeMobygamesRefreshPayload(existing, {
      mobygamesGameId: refreshed.mobygamesGameId,
      mobyScore: refreshed.mobyScore,
      reviewScore: refreshed.reviewScore,
      reviewUrl: refreshed.reviewUrl,
    });
  }

  return mergeMetacriticRefreshPayload(existing, {
    metacriticScore: refreshed.metacriticScore,
    metacriticUrl: refreshed.metacriticUrl,
  });
}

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

async function readNotificationPreferences(pool: Pool): Promise<NotificationPreferences> {
  // Current deployment model is single-user/personal server, so notification
  // settings are treated as global preferences from the shared settings table.
  // If this becomes multi-user, this read path must be scoped per user/device.
  const result = await pool.query<{ setting_key: string; setting_value: string }>(
    `
    SELECT setting_key, setting_value
    FROM settings
    WHERE setting_key = ANY($1::text[])
    `,
    [[RELEASE_NOTIFICATIONS_ENABLED_KEY, RELEASE_NOTIFICATION_EVENTS_KEY]]
  );

  const valueByKey = new Map(result.rows.map((row) => [row.setting_key, row.setting_value]));
  const enabled = coercePreferenceBoolean(valueByKey.get(RELEASE_NOTIFICATIONS_ENABLED_KEY), false);
  const eventDefaults = { set: true, changed: true, removed: true, day: true, sale: true };
  const eventsRaw = valueByKey.get(RELEASE_NOTIFICATION_EVENTS_KEY);

  if (!eventsRaw) {
    return { enabled, events: eventDefaults };
  }

  try {
    const parsed = JSON.parse(eventsRaw) as Record<string, unknown>;
    const events = {
      set: coercePreferenceBoolean(parsed['set'], true),
      changed: coercePreferenceBoolean(parsed['changed'], true),
      removed: coercePreferenceBoolean(parsed['removed'], true),
      day: coercePreferenceBoolean(parsed['day'], true),
      sale: coercePreferenceBoolean(parsed[RELEASE_NOTIFICATION_EVENT_SALE_KEY], true),
    };
    return {
      enabled,
      events,
    };
  } catch {
    return { enabled, events: eventDefaults };
  }
}

function isEventEnabled(preferences: NotificationPreferences, type: ReleaseEventType): boolean {
  if (!preferences.enabled) {
    return false;
  }

  if (type === 'release_date_set') {
    return preferences.events.set;
  }

  if (type === 'release_date_changed') {
    return preferences.events.changed;
  }

  if (type === 'release_date_removed') {
    return preferences.events.removed;
  }

  return preferences.events.day;
}

function buildReleaseEvents(args: {
  igdbGameId: string;
  platformIgdbId: number;
  title: string;
  releaseBefore: ReleaseInfo;
  releaseAfter: ReleaseInfo;
  now: Date;
}): ReleaseEvent[] {
  const events: ReleaseEvent[] = [];
  const before = args.releaseBefore;
  const after = args.releaseAfter;
  const beforeKnown = before.precision !== 'unknown' && before.marker !== null;
  const afterKnown = after.precision !== 'unknown' && after.marker !== null;

  if (!beforeKnown && afterKnown) {
    const afterMarker = after.marker ?? 'unknown';
    const afterDisplay = after.display ?? afterMarker;
    events.push({
      type: 'release_date_set',
      title: 'Release date set',
      body: buildReleaseEventBody(args.title, `Release timing: ${afterDisplay}.`),
      eventKey: `release_date_set:${args.igdbGameId}:${String(args.platformIgdbId)}:${after.precision}:${afterMarker}`,
      releaseMarker: afterMarker,
    });
  }

  if (
    beforeKnown &&
    afterKnown &&
    (before.marker !== after.marker || before.precision !== after.precision)
  ) {
    const beforeMarker = before.marker ?? 'unknown';
    const afterMarker = after.marker ?? 'unknown';
    const beforeDisplay = before.display ?? beforeMarker;
    const afterDisplay = after.display ?? afterMarker;
    events.push({
      type: 'release_date_changed',
      title: 'Release date changed',
      body: buildReleaseEventBody(args.title, `${beforeDisplay} -> ${afterDisplay}.`),
      eventKey: `release_date_changed:${args.igdbGameId}:${String(args.platformIgdbId)}:${before.precision}:${beforeMarker}:${after.precision}:${afterMarker}`,
      releaseMarker: afterMarker,
    });
  }

  if (beforeKnown && !afterKnown) {
    const beforeMarker = before.marker ?? 'unknown';
    events.push({
      type: 'release_date_removed',
      title: 'Release date removed',
      body: buildReleaseEventBody(args.title, 'Release date removed.'),
      eventKey: `release_date_removed:${args.igdbGameId}:${String(args.platformIgdbId)}:${before.precision}:${beforeMarker}`,
      releaseMarker: null,
    });
  }

  if (
    after.precision === 'day' &&
    after.marker !== null &&
    after.marker === formatDateOnly(args.now)
  ) {
    // This can evaluate true across multiple monitor runs on release day; delivery
    // remains single-shot via event_key reservation in release_notification_log.
    events.push({
      type: 'release_day',
      title: 'Releases today',
      body: buildReleaseEventBody(args.title, 'releases today.'),
      eventKey: `release_day:${args.igdbGameId}:${String(args.platformIgdbId)}:${after.marker}`,
      releaseMarker: after.marker,
    });
  }

  return events;
}

async function reserveNotificationLog(
  pool: Pool,
  event: ReleaseEvent,
  igdbGameId: string,
  platformIgdbId: number
): Promise<boolean> {
  const result = await pool.query<{ inserted: number }>(
    `
    INSERT INTO release_notification_log (event_type, igdb_game_id, platform_igdb_id, event_key, payload, sent_count)
    VALUES ($1, $2, $3, $4, $5::jsonb, 0)
    ON CONFLICT (event_key) DO NOTHING
    RETURNING 1 AS inserted
    `,
    [
      event.type,
      igdbGameId,
      platformIgdbId,
      event.eventKey,
      JSON.stringify({
        title: event.title,
        body: event.body,
        releaseDate: event.releaseMarker,
      }),
    ]
  );

  return (result.rowCount ?? 0) > 0;
}

async function finalizeNotificationLog(
  pool: Pool,
  event: ReleaseEvent,
  eventKey: string,
  sentCount: number
): Promise<void> {
  await pool.query(
    `
    UPDATE release_notification_log
    SET payload = $1::jsonb, sent_count = $2
    WHERE event_key = $3
    `,
    [
      JSON.stringify({
        title: event.title,
        body: event.body,
        releaseDate: event.releaseMarker,
      }),
      sentCount,
      eventKey,
    ]
  );
}

async function releaseNotificationLogReservation(pool: Pool, eventKey: string): Promise<void> {
  await pool.query(
    `
    DELETE FROM release_notification_log
    WHERE event_key = $1
      AND sent_count = 0
    `,
    [eventKey]
  );
}

async function withGameLock(
  pool: Pool,
  igdbGameId: string,
  platformIgdbId: number,
  handler: () => Promise<void>
): Promise<boolean> {
  const client = await pool.connect();
  let shouldDestroyClient = false;

  try {
    // Session-level advisory lock: this lock remains held on this connection
    // until explicit pg_advisory_unlock (or connection termination). We keep
    // this client checked out while handler() runs to serialize per-game work.
    const lockResult = await client.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock(hashtext($1), $2) AS locked',
      [igdbGameId, platformIgdbId]
    );
    const locked = lockResult.rows[0]?.locked ?? false;

    if (!locked) {
      return false;
    }

    let handlerError: Error | null = null;
    try {
      await handler();
    } catch (error) {
      handlerError = error instanceof Error ? error : new Error(String(error));
    }

    try {
      await client.query('SELECT pg_advisory_unlock(hashtext($1), $2)', [
        igdbGameId,
        platformIgdbId,
      ]);
    } catch (error) {
      shouldDestroyClient = true;
      if (handlerError !== null) {
        throw handlerError;
      }
      throw error instanceof Error ? error : new Error(String(error));
    }

    if (handlerError !== null) {
      throw handlerError;
    }

    return true;
  } finally {
    client.release(shouldDestroyClient);
  }
}

async function upsertWatchState(
  pool: Pool,
  args: {
    igdbGameId: string;
    platformIgdbId: number;
    release: ReleaseInfo;
    releaseState: ReleaseState;
    lastIgdbRefreshAt: string | null;
    lastHltbRefreshAt: string | null;
    lastMetacriticRefreshAt: string | null;
    nextCheckAt: string;
    sentEventTypes: Set<ReleaseEventType>;
    releaseBefore: ReleaseInfo;
    releaseStateBefore: ReleaseState;
  }
): Promise<void> {
  const updateSetAt = args.sentEventTypes.has('release_date_set') ? new Date().toISOString() : null;
  const updateChangeAt = args.sentEventTypes.has('release_date_changed')
    ? new Date().toISOString()
    : null;
  const updateUnsetAt = args.sentEventTypes.has('release_date_removed')
    ? new Date().toISOString()
    : null;
  const updateReleaseDay =
    args.sentEventTypes.has('release_day') && args.release.date ? args.release.date : null;

  await pool.query(
    `
    INSERT INTO release_watch_state (
      igdb_game_id,
      platform_igdb_id,
      last_known_release_marker,
      last_known_release_precision,
      last_known_release_date,
      last_known_release_year,
      last_seen_state,
      last_igdb_refresh_at,
      last_hltb_refresh_at,
      last_metacritic_refresh_at,
      next_check_at,
      last_notified_set_at,
      last_notified_change_at,
      last_notified_unset_at,
      last_notified_release_day,
      last_error,
      updated_at
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $9::timestamptz, $10::timestamptz, $11::timestamptz, $12::timestamptz, $13::timestamptz, $14::timestamptz, $15, NULL, NOW())
    ON CONFLICT (igdb_game_id, platform_igdb_id)
    DO UPDATE SET
      last_known_release_marker = EXCLUDED.last_known_release_marker,
      last_known_release_precision = EXCLUDED.last_known_release_precision,
      last_known_release_date = EXCLUDED.last_known_release_date,
      last_known_release_year = EXCLUDED.last_known_release_year,
      last_seen_state = EXCLUDED.last_seen_state,
      last_igdb_refresh_at = EXCLUDED.last_igdb_refresh_at,
      last_hltb_refresh_at = EXCLUDED.last_hltb_refresh_at,
      last_metacritic_refresh_at = EXCLUDED.last_metacritic_refresh_at,
      next_check_at = EXCLUDED.next_check_at,
      last_notified_set_at = COALESCE(EXCLUDED.last_notified_set_at, release_watch_state.last_notified_set_at),
      last_notified_change_at = COALESCE(EXCLUDED.last_notified_change_at, release_watch_state.last_notified_change_at),
      last_notified_unset_at = COALESCE(EXCLUDED.last_notified_unset_at, release_watch_state.last_notified_unset_at),
      last_notified_release_day = COALESCE(EXCLUDED.last_notified_release_day, release_watch_state.last_notified_release_day),
      last_error = NULL,
      updated_at = NOW()
    `,
    [
      args.igdbGameId,
      args.platformIgdbId,
      args.release.marker,
      args.release.precision,
      args.release.date,
      args.release.year,
      args.releaseState,
      args.lastIgdbRefreshAt,
      args.lastHltbRefreshAt,
      args.lastMetacriticRefreshAt,
      args.nextCheckAt,
      updateSetAt,
      updateChangeAt,
      updateUnsetAt,
      updateReleaseDay,
    ]
  );

  if (config.releaseMonitorDebugLogs) {
    console.info('[release-monitor] state_updated', {
      igdbGameId: args.igdbGameId,
      platformIgdbId: args.platformIgdbId,
      releaseDateBefore: args.releaseBefore.marker,
      releaseDateAfter: args.release.marker,
      releasePrecisionBefore: args.releaseBefore.precision,
      releasePrecisionAfter: args.release.precision,
      releaseStateBefore: args.releaseStateBefore,
      releaseStateAfter: args.releaseState,
      nextCheckAt: args.nextCheckAt,
      sentEvents: [...args.sentEventTypes],
    });
  }
}

function computeNextCheckAt(
  release: ReleaseInfo,
  now: Date,
  hltbEligible: boolean,
  lastHltbRefreshAt: string | null,
  metacriticEligible: boolean,
  lastMetacriticRefreshAt: string | null
): string {
  const nowMs = now.getTime();
  let nextReleaseCheckMs = nowMs + ONE_DAY_MS;

  if (release.precision === 'unknown') {
    const currentYear = now.getUTCFullYear();
    if (release.year !== null && release.year < currentYear) {
      nextReleaseCheckMs = nowMs + 365 * ONE_DAY_MS;
    } else {
      nextReleaseCheckMs = nowMs + 7 * ONE_DAY_MS;
    }
  } else if (release.precision === 'day' && release.date) {
    const releaseMs = Date.parse(`${release.date}T00:00:00.000Z`);
    const deltaDays = Math.floor((releaseMs - nowMs) / ONE_DAY_MS);

    if (deltaDays >= 0 && deltaDays <= 30) {
      nextReleaseCheckMs = nowMs + 6 * 60 * 60 * 1000;
    } else if (deltaDays >= 31 && deltaDays <= 120) {
      nextReleaseCheckMs = nowMs + ONE_DAY_MS;
    } else if (deltaDays < 0 && Math.abs(deltaDays) <= 30) {
      nextReleaseCheckMs = nowMs + ONE_DAY_MS;
    } else {
      nextReleaseCheckMs = nowMs + 365 * ONE_DAY_MS;
    }
  } else if (release.precision === 'month' || release.precision === 'quarter') {
    const releaseMs = getReleaseInfoTimestamp(release);
    if (releaseMs !== null) {
      const deltaDays = Math.floor((releaseMs - nowMs) / ONE_DAY_MS);
      nextReleaseCheckMs = deltaDays > 0 ? nowMs + 7 * ONE_DAY_MS : nowMs + 30 * ONE_DAY_MS;
    } else {
      nextReleaseCheckMs = nowMs + 7 * ONE_DAY_MS;
    }
  } else if (release.precision === 'year') {
    const currentYear = now.getUTCFullYear();
    if (release.year !== null && release.year < currentYear) {
      nextReleaseCheckMs = nowMs + 365 * ONE_DAY_MS;
    } else {
      nextReleaseCheckMs = nowMs + 30 * ONE_DAY_MS;
    }
  }

  let nextRefreshCheckMs = Number.POSITIVE_INFINITY;
  if (hltbEligible) {
    const hltbIntervalMs = Math.max(1, config.hltbPeriodicRefreshDays) * ONE_DAY_MS;
    const hltbLastMs = lastHltbRefreshAt ? Date.parse(lastHltbRefreshAt) : Number.NaN;
    const nextHltbCheckMs = Number.isFinite(hltbLastMs) ? hltbLastMs + hltbIntervalMs : nowMs;
    nextRefreshCheckMs = Math.min(nextRefreshCheckMs, nextHltbCheckMs);
  }

  if (metacriticEligible) {
    const metacriticIntervalMs = Math.max(1, config.metacriticPeriodicRefreshDays) * ONE_DAY_MS;
    const metacriticLastMs = lastMetacriticRefreshAt
      ? Date.parse(lastMetacriticRefreshAt)
      : Number.NaN;
    const nextMetacriticCheckMs = Number.isFinite(metacriticLastMs)
      ? metacriticLastMs + metacriticIntervalMs
      : nowMs;
    nextRefreshCheckMs = Math.min(nextRefreshCheckMs, nextMetacriticCheckMs);
  }

  // Avoid long stale windows for unreleased games when IGDB refines dates.
  if (deriveReleaseState(release, now) === 'scheduled') {
    nextReleaseCheckMs = Math.min(nextReleaseCheckMs, nowMs + MAX_UNRELEASED_NEXT_CHECK_MS);
  }

  return new Date(Math.min(nextReleaseCheckMs, nextRefreshCheckMs)).toISOString();
}

function isHltbRefreshDue(
  lastHltbRefreshAt: string | null,
  payload: Record<string, unknown>,
  now: Date
): boolean {
  const hasHltb = hasHltbValues(payload);
  if (!hasHltb) {
    return true;
  }

  if (!lastHltbRefreshAt) {
    return true;
  }

  const refreshedAtMs = Date.parse(lastHltbRefreshAt);
  if (!Number.isFinite(refreshedAtMs)) {
    return true;
  }

  const ageMs = now.getTime() - refreshedAtMs;
  return ageMs >= Math.max(1, config.hltbPeriodicRefreshDays) * ONE_DAY_MS;
}

function hasHltbValues(payload: Record<string, unknown>): boolean {
  const hltbMainHours = payload['hltbMainHours'];
  const hltbMainExtraHours = payload['hltbMainExtraHours'];
  const hltbCompletionistHours = payload['hltbCompletionistHours'];
  const hasMainHours = typeof hltbMainHours === 'number' && Number.isFinite(hltbMainHours);
  const hasMainExtraHours =
    typeof hltbMainExtraHours === 'number' && Number.isFinite(hltbMainExtraHours);
  const hasCompletionistHours =
    typeof hltbCompletionistHours === 'number' && Number.isFinite(hltbCompletionistHours);

  return hasMainHours || hasMainExtraHours || hasCompletionistHours;
}

function isReviewRefreshDue(lastReviewRefreshAt: string | null, now: Date): boolean {
  if (!lastReviewRefreshAt) {
    return true;
  }

  const refreshedAtMs = Date.parse(lastReviewRefreshAt);
  if (!Number.isFinite(refreshedAtMs)) {
    return true;
  }

  const ageMs = now.getTime() - refreshedAtMs;
  return ageMs >= Math.max(1, config.metacriticPeriodicRefreshDays) * ONE_DAY_MS;
}

/**
 * Whether the game shows HLTB times with no known read date that a refresh can date, so the
 * monitor should refresh it whatever its release age. Only a game with a saved HLTB game
 * qualifies: that refresh reads the saved game alone (see pinHltbToSavedMatch).
 */
function needsHltbFetchedAt(payload: Record<string, unknown>): boolean {
  return (
    hasPositiveHltbValues(payload) &&
    stringOrNull(payload['hltbFetchedAt']) === null &&
    !isHltbLockUnpinned(payload) &&
    hasSavedHltbMatch(payload)
  );
}

/** Whether the game has a saved HLTB game (id or page) a refresh can be pinned to. */
function hasSavedHltbMatch(payload: Record<string, unknown>): boolean {
  const query = resolveHltbRefreshQuery(payload, '', null, { pinToSavedMatch: true });
  return query.preferredHltbGameId !== null || query.preferredHltbUrl !== null;
}

/** Whether any HLTB time is above zero, as game detail requires to show them. */
function hasPositiveHltbValues(values: {
  hltbMainHours?: unknown;
  hltbMainExtraHours?: unknown;
  hltbCompletionistHours?: unknown;
}): boolean {
  return [values.hltbMainHours, values.hltbMainExtraHours, values.hltbCompletionistHours].some(
    (value) => typeof value === 'number' && Number.isFinite(value) && value > 0
  );
}

/** Whether a review refresh read an actual score (not just a matched page). */
function hasRefreshedReviewScore(refreshed: RefreshedReviewPayload): boolean {
  const score =
    refreshed.source === 'mobygames' ? refreshed.reviewScore : refreshed.metacriticScore;
  return typeof score === 'number' && Number.isFinite(score) && score > 0;
}

/**
 * A locked HLTB match with neither a saved HLTB game nor a saved search query: nothing pins
 * what the user chose, so a refresh could only take the search's top result.
 */
function isHltbLockUnpinned(payload: Record<string, unknown>): boolean {
  if (!isProviderMatchLocked(payload, 'hltbMatchLocked')) {
    return false;
  }
  const query = resolveHltbRefreshQuery(payload, '', null);
  return (
    query.preferredHltbGameId === null &&
    query.preferredHltbUrl === null &&
    stringOrNull(payload['hltbMatchQueryTitle']) === null
  );
}

/** The review equivalent of isHltbLockUnpinned: locked with no saved page, game or query. */
function isReviewLockUnpinned(payload: Record<string, unknown>): boolean {
  if (!isProviderMatchLocked(payload, 'reviewMatchLocked')) {
    return false;
  }
  const query = resolveReviewRefreshQuery(payload, '', null, 0);
  return (
    query.reviewMatchMobygamesGameId === null &&
    query.preferredReviewUrl === null &&
    stringOrNull(payload['reviewMatchQueryTitle']) === null
  );
}

/**
 * Whether the game shows a review score with no known read date that a refresh can date:
 * Metacritic (or unknown) scores with a saved Metacritic page, and MobyGames scores with a
 * known MobyGames game. Either is re-read from that saved page or game alone.
 */
function needsReviewFetchedAt(payload: Record<string, unknown>): boolean {
  if (
    !hasReviewScoreValues(payload) ||
    stringOrNull(payload['reviewFetchedAt']) !== null ||
    isReviewLockUnpinned(payload)
  ) {
    return false;
  }
  const reviewSource = stringOrNull(payload['reviewSource']);
  if (reviewSource === null || reviewSource === 'metacritic') {
    return resolveSavedMetacriticUrl(payload) !== null;
  }
  return reviewSource === 'mobygames' && resolveRefreshMobygamesGameId(payload) !== null;
}

/** Whether the game shows a review score (any source), as game detail does. */
function hasReviewScoreValues(payload: Record<string, unknown>): boolean {
  return [payload['reviewScore'], payload['metacriticScore']].some(
    (value) => typeof value === 'number' && Number.isFinite(value) && value > 0
  );
}

function hasMetacriticValues(payload: Record<string, unknown>): boolean {
  const metacriticScore = payload['metacriticScore'];
  const hasFiniteScore = typeof metacriticScore === 'number' && Number.isFinite(metacriticScore);
  return hasFiniteScore || stringOrNull(payload['metacriticUrl']) !== null;
}

function deriveReleaseState(release: ReleaseInfo, now: Date): ReleaseState {
  if (release.precision === 'unknown' || release.marker === null) {
    return 'unknown';
  }

  if (release.precision !== 'day') {
    const releaseTimestamp = getReleaseInfoTimestamp(release);
    if (releaseTimestamp === null) {
      return 'unknown';
    }

    return releaseTimestamp > now.getTime() ? 'scheduled' : 'released';
  }

  const nowDate = formatDateOnly(now);
  return release.date !== null && release.date > nowDate ? 'scheduled' : 'released';
}

function normalizeReleaseState(value: string | null): ReleaseState | null {
  if (value === 'unknown' || value === 'scheduled' || value === 'released') {
    return value;
  }

  return null;
}

function isWithinPastYears(release: ReleaseInfo, now: Date, years: number): boolean {
  if (release.precision === 'unknown' || release.marker === null) {
    return false;
  }

  const releaseMs = getReleaseInfoTimestamp(release);
  if (releaseMs === null) {
    return false;
  }

  if (!Number.isFinite(releaseMs)) {
    return false;
  }

  if (releaseMs > now.getTime()) {
    return false;
  }

  const thresholdMs = now.getTime() - Math.max(1, years) * 365 * ONE_DAY_MS;
  return releaseMs >= thresholdMs;
}

function deriveReleaseInfo(input: {
  marker: string | null;
  precision: ReleasePrecision | null;
  releaseDate: string | null;
  releaseYear: number | null;
}): ReleaseInfo {
  if (input.precision && input.precision !== 'unknown' && input.marker) {
    return normalizeReleaseInfoFromPrecision(input.precision, input.marker);
  }

  const fromDate = parseReleaseMarkerFromString(input.releaseDate);
  if (fromDate) {
    return normalizeReleaseInfoFromPrecision(fromDate.precision, fromDate.marker);
  }

  if (input.releaseYear !== null) {
    return normalizeReleaseInfoFromPrecision('year', String(input.releaseYear));
  }

  return {
    precision: 'unknown',
    marker: null,
    date: null,
    year: null,
    display: null,
  };
}

function normalizeReleaseInfoFromPrecision(
  precision: ReleasePrecision,
  marker: string
): ReleaseInfo {
  const normalizedMarker = marker.trim();

  if (precision === 'day') {
    const day = normalizeDateString(normalizedMarker);
    if (day === null) {
      return {
        precision: 'unknown',
        marker: null,
        date: null,
        year: null,
        display: null,
      };
    }

    return {
      precision: 'day',
      marker: day,
      date: day,
      year: integerOrNull(day.slice(0, 4)),
      display: formatReleaseNotificationDate(day),
    };
  }

  if (precision === 'month') {
    const monthMatch = normalizedMarker.match(/^(\d{4})-(\d{2})$/);
    if (!monthMatch) {
      return {
        precision: 'unknown',
        marker: null,
        date: null,
        year: null,
        display: null,
      };
    }
    const monthValue = Number.parseInt(monthMatch[2], 10);
    if (!Number.isInteger(monthValue) || monthValue < 1 || monthValue > 12) {
      return {
        precision: 'unknown',
        marker: null,
        date: null,
        year: null,
        display: null,
      };
    }

    return {
      precision: 'month',
      marker: `${monthMatch[1]}-${monthMatch[2]}`,
      date: null,
      year: integerOrNull(monthMatch[1]),
      display: formatReleaseNotificationMonthYear(`${monthMatch[1]}-${monthMatch[2]}`),
    };
  }

  if (precision === 'quarter') {
    const quarterMatch = normalizedMarker.match(/^(\d{4})-Q([1-4])$/i);
    if (!quarterMatch) {
      return {
        precision: 'unknown',
        marker: null,
        date: null,
        year: null,
        display: null,
      };
    }

    const year = quarterMatch[1];
    const quarter = quarterMatch[2];
    return {
      precision: 'quarter',
      marker: `${year}-Q${quarter}`,
      date: null,
      year: integerOrNull(year),
      display: `Q${quarter} ${year}`,
    };
  }

  if (precision === 'year') {
    const yearMatch = normalizedMarker.match(/^(\d{4})$/);
    if (!yearMatch) {
      return {
        precision: 'unknown',
        marker: null,
        date: null,
        year: null,
        display: null,
      };
    }

    return {
      precision: 'year',
      marker: yearMatch[1],
      date: null,
      year: integerOrNull(yearMatch[1]),
      display: yearMatch[1],
    };
  }

  return {
    precision: 'unknown',
    marker: null,
    date: null,
    year: null,
    display: null,
  };
}

function parseReleaseMarkerFromString(value: string | null): {
  precision: ReleasePrecision;
  marker: string;
} | null {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (!normalized) {
    return null;
  }

  const day = normalizeDateString(normalized);
  if (day !== null) {
    return { precision: 'day', marker: day };
  }

  const monthMatch = normalized.match(/^(\d{4})-(\d{2})$/);
  if (monthMatch) {
    return { precision: 'month', marker: `${monthMatch[1]}-${monthMatch[2]}` };
  }

  const quarterMatch = normalized.match(/^(\d{4})-Q([1-4])$/i);
  if (quarterMatch) {
    return { precision: 'quarter', marker: `${quarterMatch[1]}-Q${quarterMatch[2]}` };
  }

  const yearMatch = normalized.match(/^(\d{4})$/);
  if (yearMatch) {
    return { precision: 'year', marker: yearMatch[1] };
  }

  const quarterNaturalMatch = normalized.match(/^Q([1-4])\s+(\d{4})$/i);
  if (quarterNaturalMatch) {
    return { precision: 'quarter', marker: `${quarterNaturalMatch[2]}-Q${quarterNaturalMatch[1]}` };
  }

  return null;
}

function getReleaseInfoTimestamp(release: ReleaseInfo): number | null {
  if (release.precision === 'day' && release.date) {
    const ms = Date.parse(`${release.date}T00:00:00.000Z`);
    return Number.isFinite(ms) ? ms : null;
  }

  if (release.precision === 'month' && release.marker) {
    const ms = Date.parse(`${release.marker}-01T00:00:00.000Z`);
    return Number.isFinite(ms) ? ms : null;
  }

  if (release.precision === 'quarter' && release.marker) {
    const match = release.marker.match(/^(\d{4})-Q([1-4])$/i);
    if (!match) {
      return null;
    }

    const year = Number.parseInt(match[1], 10);
    const quarter = Number.parseInt(match[2], 10);
    const month = quarter * 3 - 2;
    const monthLabel = String(month).padStart(2, '0');
    const ms = Date.parse(`${String(year)}-${monthLabel}-01T00:00:00.000Z`);
    return Number.isFinite(ms) ? ms : null;
  }

  if (release.precision === 'year' && release.year !== null) {
    const ms = Date.parse(`${String(release.year)}-01-01T00:00:00.000Z`);
    return Number.isFinite(ms) ? ms : null;
  }

  return null;
}

function normalizeReleasePrecision(value: string | null): ReleasePrecision | null {
  if (
    value === 'unknown' ||
    value === 'year' ||
    value === 'quarter' ||
    value === 'month' ||
    value === 'day'
  ) {
    return value;
  }

  return null;
}

function formatDateOnly(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function formatReleaseNotificationDate(dateString: string): string {
  const parsed = parseDateOnlyAsLocalDate(dateString);
  if (!parsed) {
    return dateString;
  }

  return RELEASE_NOTIFICATION_FULL_DATE_FORMATTER.format(parsed);
}

function formatReleaseNotificationMonthYear(monthString: string): string {
  const parsed = parseMonthOnlyAsLocalDate(monthString);
  if (!parsed) {
    return monthString;
  }

  return RELEASE_NOTIFICATION_MONTH_YEAR_FORMATTER.format(parsed);
}

function buildReleaseEventBody(gameTitle: string, detail: string): string {
  const normalizedDetail = detail.trim();
  if (normalizedDetail.length === 0) {
    return clampTextWithEllipsis(gameTitle, MAX_NOTIFICATION_BODY);
  }

  const titleDetailSeparator = ': ';
  const minimumTitleBudget = 4;
  const maxDetailLength = Math.max(
    1,
    MAX_NOTIFICATION_BODY - titleDetailSeparator.length - minimumTitleBudget
  );
  const clampedDetail = clampTextWithEllipsis(normalizedDetail, maxDetailLength);
  const suffix = `${titleDetailSeparator}${clampedDetail}`;
  const titleBudget = Math.max(minimumTitleBudget, MAX_NOTIFICATION_BODY - suffix.length);
  const displayTitle = clampTextWithEllipsis(gameTitle, titleBudget);
  return `${displayTitle}${suffix}`;
}

function parseMonthOnlyAsLocalDate(value: string): Date | null {
  const normalized = value.trim();
  const match = normalized.match(/^(\d{4})-(\d{2})$/);
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  if (!Number.isFinite(year) || !Number.isFinite(monthIndex)) {
    return null;
  }
  if (monthIndex < 0 || monthIndex > 11) {
    return null;
  }

  const date = createLocalDatePreservingFullYear(year, monthIndex, 1);
  return date.getFullYear() === year && date.getMonth() === monthIndex ? date : null;
}

function parseDateOnlyAsLocalDate(value: string): Date | null {
  const normalized = value.trim();
  const match = normalized.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const day = Number(match[3]);
  if (!Number.isFinite(year) || !Number.isFinite(monthIndex) || !Number.isFinite(day)) {
    return null;
  }

  const date = createLocalDatePreservingFullYear(year, monthIndex, day);
  return date.getFullYear() === year && date.getMonth() === monthIndex && date.getDate() === day
    ? date
    : null;
}

function createLocalDatePreservingFullYear(year: number, monthIndex: number, day: number): Date {
  const date = new Date(0);
  date.setHours(0, 0, 0, 0);
  date.setFullYear(year, monthIndex, day);
  return date;
}

function normalizeDateString(value: string | null | undefined): string | null {
  const normalized = typeof value === 'string' ? value.trim() : '';

  const isoPrefixMatch = normalized.match(/^(\d{4}-\d{2}-\d{2})(?:T.*)?$/);
  if (!isoPrefixMatch) {
    return null;
  }

  return isoPrefixMatch[1];
}

function stringOrNull(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const normalized = value.trim();
  return normalized.length > 0 ? normalized : null;
}

function stringOrFallback(value: unknown, fallback: string): string {
  return stringOrNull(value) ?? fallback;
}

function integerOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value)) {
    return value;
  }

  if (typeof value === 'string') {
    const parsed = Number.parseInt(value.trim(), 10);
    return Number.isInteger(parsed) ? parsed : null;
  }

  return null;
}

function numberOrNull(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null;
  }

  return value;
}

function finiteNumberOrNull(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }

  return value;
}

function finiteNumberFromNumberOrString(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === 'string') {
    const parsed = Number.parseFloat(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

function normalizeReviewScore(value: number | null): number | null {
  if (value === null || !Number.isFinite(value) || value < 0 || value > 100) {
    return null;
  }
  return Math.round(value * 10) / 10;
}

function normalizeRawMobyScore(value: number | null): number | null {
  if (value === null || !Number.isFinite(value) || value <= 0 || value > 10) {
    return null;
  }
  return Math.round(value * 10) / 10;
}

function arrayOfStringsOrEmpty(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
    .filter((entry) => entry.length > 0);
}

function arrayOfReleaseDatesOrEmpty(value: unknown): PlatformReleaseDate[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((entry) => normalizePlatformReleaseDate(entry))
    .filter((entry): entry is PlatformReleaseDate => entry !== null)
    .filter((entry, index, items) => {
      return (
        items.findIndex(
          (candidate) =>
            candidate.platformIgdbId === entry.platformIgdbId &&
            candidate.precision === entry.precision &&
            candidate.marker === entry.marker
        ) === index
      );
    });
}

function normalizePlatformReleaseDate(value: unknown): PlatformReleaseDate | null {
  if (!isRecord(value)) {
    return null;
  }

  const platformIgdbId = integerOrNull(value['platformIgdbId']);
  const precision = normalizeReleasePrecision(stringOrNull(value['precision']));
  const marker = stringOrNull(value['marker']);

  if (platformIgdbId === null || precision === null) {
    return null;
  }

  if (precision !== 'unknown' && marker === null) {
    return null;
  }

  return {
    platformIgdbId,
    precision,
    marker,
  };
}

function getReleasePrecisionRank(precision: ReleasePrecision): number {
  if (precision === 'day') {
    return 4;
  }

  if (precision === 'month') {
    return 3;
  }

  if (precision === 'quarter') {
    return 2;
  }

  if (precision === 'year') {
    return 1;
  }

  return 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function buildPayloadPatch(
  current: Record<string, unknown>,
  next: Record<string, unknown>
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const [key, nextValue] of Object.entries(next)) {
    const currentValue = current[key];
    if (!isDeepStrictEqual(currentValue, nextValue)) {
      patch[key] = nextValue;
    }
  }
  return patch;
}

function createMonitorRunStats(): MonitorRunStats {
  return {
    startedAtIso: new Date().toISOString(),
    dueGames: 0,
    activeTokensAtStart: 0,
    processedWithLock: 0,
    lockSkipped: 0,
    gameFailures: 0,
    igdbRefreshAttempts: 0,
    igdbRefreshSuccesses: 0,
    hltbRefreshAttempts: 0,
    hltbRefreshSuccesses: 0,
    hltbRefreshTransportFailures: 0,
    reviewRefreshAttempts: 0,
    reviewRefreshSuccesses: 0,
    reviewRefreshTransportFailures: 0,
    eventsConsidered: 0,
    eventsDisabled: 0,
    eventsReleaseDayAlreadyNotified: 0,
    eventsSkippedNoTokens: 0,
    eventsSkippedDuplicate: 0,
    eventsReserved: 0,
    sendAttempts: 0,
    sendBatchSuccess: 0,
    sendBatchFailure: 0,
    sendNoSuccessReservationsReleased: 0,
    eventsSent: 0,
    invalidTokensDeactivated: 0,
    tokenCleanupRan: false,
    tokensDeactivatedByCleanup: 0,
    tokensPrunedByCleanup: 0,
  };
}

async function loadActiveTokenSet(pool: Pool): Promise<Set<string>> {
  const activeTokenSet = new Set<string>();
  const pageSize = 1000;
  let cursor: string | null = null;
  let capped = false;

  for (;;) {
    let rows: Array<{ token: string }>;
    if (cursor === null) {
      const result = await pool.query<{ token: string }>(
        `
        SELECT token
        FROM fcm_tokens
        WHERE is_active = TRUE
        ORDER BY token ASC
        LIMIT $1
        `,
        [pageSize]
      );
      rows = result.rows;
    } else {
      const result = await pool.query<{ token: string }>(
        `
        SELECT token
        FROM fcm_tokens
        WHERE is_active = TRUE
          AND token > $1
        ORDER BY token ASC
        LIMIT $2
        `,
        [cursor, pageSize]
      );
      rows = result.rows;
    }

    if (rows.length === 0) {
      break;
    }

    for (const row of rows) {
      if (activeTokenSet.size >= MAX_ACTIVE_TOKENS_PER_RUN) {
        capped = true;
        break;
      }
      activeTokenSet.add(row.token);
    }

    if (capped) {
      break;
    }

    const lastToken = rows[rows.length - 1]?.token;
    if (typeof lastToken !== 'string' || rows.length < pageSize) {
      break;
    }

    cursor = lastToken;
  }

  if (capped) {
    console.warn('[release-monitor] active_tokens_capped', {
      maxActiveTokensPerRun: MAX_ACTIVE_TOKENS_PER_RUN,
      loadedActiveTokens: activeTokenSet.size,
    });
  }

  return activeTokenSet;
}

function emitRunSummary(stats: MonitorRunStats): void {
  const shouldLog =
    config.releaseMonitorDebugLogs ||
    stats.dueGames > 0 ||
    stats.tokenCleanupRan ||
    stats.eventsSent > 0 ||
    stats.gameFailures > 0;

  if (!shouldLog) {
    return;
  }

  console.info('[release-monitor] run_summary', stats);

  const healthWarnings = evaluateRunHealth(stats);
  healthWarnings.forEach((warning) => {
    console.warn('[release-monitor] run_health_warning', warning);
  });
}

async function runFcmTokenCleanupIfDue(
  pool: Pool,
  stats: MonitorRunStats,
  runtimeState: MonitorRuntimeState
): Promise<void> {
  if (!config.fcmTokenCleanupEnabled) {
    return;
  }

  const nowMs = Date.now();
  if (nowMs < runtimeState.nextFcmTokenCleanupAtMs) {
    return;
  }

  runtimeState.nextFcmTokenCleanupAtMs =
    nowMs + Math.max(1, config.fcmTokenCleanupIntervalHours) * 60 * 60 * 1000;

  try {
    const staleDeactivateResult = await pool.query(
      `
      UPDATE fcm_tokens
      SET is_active = FALSE, updated_at = NOW()
      WHERE is_active = TRUE
        AND last_seen_at < NOW() - ($1::int * INTERVAL '1 day')
      `,
      [config.fcmTokenStaleDeactivateDays]
    );
    const pruneResult = await pool.query(
      `
      DELETE FROM fcm_tokens
      WHERE is_active = FALSE
        AND updated_at < NOW() - ($1::int * INTERVAL '1 day')
      `,
      [config.fcmTokenInactivePurgeDays]
    );

    stats.tokenCleanupRan = true;
    stats.tokensDeactivatedByCleanup = staleDeactivateResult.rowCount ?? 0;
    stats.tokensPrunedByCleanup = pruneResult.rowCount ?? 0;
  } catch (error) {
    console.warn('[release-monitor] token_cleanup_failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function createMonitorRuntimeState(): MonitorRuntimeState {
  return {
    nextFcmTokenCleanupAtMs: 0,
  };
}

function evaluateRunHealth(stats: MonitorRunStats): Array<{ code: string; detail: string }> {
  const warnings: Array<{ code: string; detail: string }> = [];
  const totalSendResponses = stats.sendBatchSuccess + stats.sendBatchFailure;
  const sendFailureRatio = totalSendResponses > 0 ? stats.sendBatchFailure / totalSendResponses : 0;
  if (
    totalSendResponses > 0 &&
    sendFailureRatio >= Math.max(0, config.releaseMonitorWarnSendFailureRatio)
  ) {
    warnings.push({
      code: 'send_failure_ratio_high',
      detail: `failure_ratio=${sendFailureRatio.toFixed(3)} threshold=${config.releaseMonitorWarnSendFailureRatio.toFixed(3)}`,
    });
  }

  const invalidRatio =
    stats.sendBatchSuccess > 0 ? stats.invalidTokensDeactivated / stats.sendBatchSuccess : 0;
  if (
    stats.sendBatchSuccess > 0 &&
    invalidRatio >= Math.max(0, config.releaseMonitorWarnInvalidTokenRatio)
  ) {
    warnings.push({
      code: 'invalid_token_ratio_high',
      detail: `invalid_ratio=${invalidRatio.toFixed(3)} threshold=${config.releaseMonitorWarnInvalidTokenRatio.toFixed(3)}`,
    });
  }

  if (stats.gameFailures > 0) {
    warnings.push({
      code: 'game_failures_present',
      detail: `game_failures=${String(stats.gameFailures)}`,
    });
  }

  return warnings;
}

export const releaseMonitorInternals = {
  processDueGames,
  processGameRow,
  enqueueReleaseMonitorGameJob,
  enqueueForcedReleaseMonitorRefreshJobs,
  evaluateForcedRefreshDue,
  buildReleaseMonitorGameJobPayload,
  queryAllEligibleGamesForForcedRefresh,
  parseDueGameRowFromPayload,
  processQueuedReleaseMonitorGame,
  buildReleaseEvents,
  computeNextCheckAt,
  deriveReleaseState,
  deriveReleaseInfo,
  normalizeReleaseInfoFromPrecision,
  parseReleaseMarkerFromString,
  getReleaseInfoTimestamp,
  normalizeReleasePrecision,
  isWithinPastYears,
  isHltbRefreshDue,
  hasHltbValues,
  isReviewRefreshDue,
  hasMetacriticValues,
  hasReviewScoreValues,
  needsHltbFetchedAt,
  isHltbLockUnpinned,
  isReviewLockUnpinned,
  hasRefreshedReviewScore,
  needsReviewFetchedAt,
  resolveRefreshMobygamesGameId,
  isProviderMatchLocked,
  finiteNumberOrNull,
  numberOrNull,
  normalizeDateString,
  resolveHltbRefreshQuery,
  resolveReviewRefreshQuery,
  mergeReviewRefreshPayload,
  mergeMetacriticRefreshPayload,
  mergeMobygamesRefreshPayload,
  resolvePlatformReleaseFromDates,
  readNotificationPreferences,
  reserveNotificationLog,
  finalizeNotificationLog,
  releaseNotificationLogReservation,
  withGameLock,
  runFcmTokenCleanupIfDue,
  createMonitorRuntimeState,
  evaluateRunHealth,
  loadActiveTokenSet,
  clearQueuedGameContextCache,
};
