import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { fetchMetadataPathFromWorker, sendWebResponse } from './metadata.js';
import { applyRouteRateLimit, ensureRateLimitRegistered } from './rate-limit.js';
import { createRevalidationCooldown, type RevalidationCooldown } from './revalidation-cooldown.js';

/**
 * GET /v1/series/:id: every game IGDB lists in one series (an IGDB "collection"), for the Series
 * timeline. Cached in Postgres the way /v1/games/:id is (igdb-cache.ts): fresh entries are served
 * as is, stale ones are served while one in-process refresh per key runs, at most once per
 * revalidation cooldown. Series contents change rarely, so there is no queued revalidation job.
 */

interface SeriesCacheRow {
  response_json: unknown;
  updated_at: string;
}

interface SeriesCacheRouteOptions {
  fetchSeries?: (seriesId: number) => Promise<Response>;
  now?: () => number;
  scheduleBackgroundRefresh?: (task: () => Promise<void>) => void;
  freshTtlSeconds?: number;
  staleTtlSeconds?: number;
  revalidationCooldownMs?: number;
}

const DEFAULT_SERIES_CACHE_FRESH_TTL_SECONDS = 86400 * 7;
const DEFAULT_SERIES_CACHE_STALE_TTL_SECONDS = 86400 * 90;
const CACHE_HEADER = 'X-GameShelf-IGDB-Cache';

export async function registerIgdbSeriesCacheRoute(
  app: FastifyInstance,
  pool: Pool,
  options: SeriesCacheRouteOptions = {}
): Promise<void> {
  await ensureRateLimitRegistered(app);

  const fetchSeries = options.fetchSeries ?? fetchSeriesFromWorker;
  const now = options.now ?? (() => Date.now());
  const scheduleBackgroundRefresh =
    options.scheduleBackgroundRefresh ??
    ((task) => {
      queueMicrotask(() => {
        void task();
      });
    });
  const freshTtlSeconds = normalizeTtlSeconds(
    options.freshTtlSeconds,
    DEFAULT_SERIES_CACHE_FRESH_TTL_SECONDS
  );
  const staleTtlSeconds = Math.max(
    freshTtlSeconds,
    normalizeTtlSeconds(options.staleTtlSeconds, DEFAULT_SERIES_CACHE_STALE_TTL_SECONDS)
  );
  const revalidationCooldown = createRevalidationCooldown({
    cooldownMs: options.revalidationCooldownMs,
    now: options.now,
  });
  const inFlightKeys = new Set<string>();

  app.route({
    method: 'GET',
    url: '/v1/series/:id',
    config: applyRouteRateLimit('metadata_game_by_id'),
    handler: async (request, reply) => {
      const seriesId = normalizeSeriesId(request.params);
      if (seriesId === null) {
        reply.header(CACHE_HEADER, 'BYPASS');
        reply.code(404).send({ error: 'Not found' });
        return;
      }

      const cacheKey = String(seriesId);
      let cacheOutcome: 'MISS' | 'BYPASS' = 'MISS';

      try {
        const cached = await pool.query<SeriesCacheRow>(
          'SELECT response_json, updated_at FROM igdb_series_cache WHERE cache_key = $1 LIMIT 1',
          [cacheKey]
        );
        const cachedRow = cached.rows[0] as SeriesCacheRow | undefined;

        if (cachedRow && isCacheableSeriesPayload(seriesId, cachedRow.response_json)) {
          const ageSeconds = getAgeSeconds(cachedRow.updated_at, now());

          if (ageSeconds <= freshTtlSeconds) {
            reply.header(CACHE_HEADER, 'HIT_FRESH');
            reply.code(200).send(cachedRow.response_json);
            return;
          }

          if (ageSeconds <= staleTtlSeconds) {
            const scheduled = scheduleRevalidation({
              seriesId,
              cacheKey,
              request,
              pool,
              fetchSeries,
              scheduleBackgroundRefresh,
              revalidationCooldown,
              inFlightKeys,
            });
            reply.header(CACHE_HEADER, 'HIT_STALE');
            reply.header('X-GameShelf-IGDB-Revalidate', scheduled ? 'scheduled' : 'skipped');
            reply.code(200).send(cachedRow.response_json);
            return;
          }
        }
      } catch (error) {
        cacheOutcome = 'BYPASS';
        request.log.warn({
          msg: 'igdb_series_cache_read_failed',
          error: error instanceof Error ? error.message : String(error),
        });
      }

      const response = await fetchSeries(seriesId);

      if (response.ok) {
        const payload = await safeReadJson(response);

        if (payload !== null && isCacheableSeriesPayload(seriesId, payload)) {
          await cancelResponseBody(response);
          await persistSeriesCacheEntry(pool, cacheKey, seriesId, payload, request);
          reply.header(CACHE_HEADER, cacheOutcome);
          reply.code(200).send(payload);
          return;
        }
      }

      reply.header(CACHE_HEADER, cacheOutcome);
      await sendWebResponse(reply, response);
    },
  });
}

function scheduleRevalidation(params: {
  seriesId: number;
  cacheKey: string;
  request: FastifyRequest;
  pool: Pool;
  fetchSeries: (seriesId: number) => Promise<Response>;
  scheduleBackgroundRefresh: (task: () => Promise<void>) => void;
  revalidationCooldown: RevalidationCooldown;
  inFlightKeys: Set<string>;
}): boolean {
  const { cacheKey, inFlightKeys } = params;

  if (inFlightKeys.has(cacheKey) || !params.revalidationCooldown.tryAcquire(cacheKey)) {
    return false;
  }

  inFlightKeys.add(cacheKey);

  try {
    params.scheduleBackgroundRefresh(async () => {
      let response: Response | null = null;
      try {
        response = await params.fetchSeries(params.seriesId);
        if (!response.ok) {
          return;
        }

        const payload = await safeReadJson(response);
        if (payload !== null && isCacheableSeriesPayload(params.seriesId, payload)) {
          await persistSeriesCacheEntry(
            params.pool,
            cacheKey,
            params.seriesId,
            payload,
            params.request
          );
        }
      } catch (error) {
        params.request.log.warn({
          msg: 'igdb_series_cache_revalidate_failed',
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        if (response) {
          await cancelResponseBody(response);
        }
        inFlightKeys.delete(cacheKey);
      }
    });
  } catch (error) {
    inFlightKeys.delete(cacheKey);
    // The refresh never started, so it doesn't count against the cooldown.
    params.revalidationCooldown.release(cacheKey);
    params.request.log.warn({
      msg: 'igdb_series_cache_revalidate_schedule_failed',
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }

  return true;
}

async function persistSeriesCacheEntry(
  pool: Pool,
  cacheKey: string,
  seriesId: number,
  payload: unknown,
  request: FastifyRequest
): Promise<void> {
  try {
    await pool.query(
      `
      INSERT INTO igdb_series_cache (cache_key, igdb_collection_id, response_json, updated_at)
      VALUES ($1, $2, $3::jsonb, NOW())
      ON CONFLICT (cache_key)
      DO UPDATE SET
        response_json = EXCLUDED.response_json,
        updated_at = NOW()
      `,
      [cacheKey, seriesId, JSON.stringify(payload)]
    );
  } catch (error) {
    request.log.warn({
      msg: 'igdb_series_cache_write_failed',
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function normalizeSeriesId(params: unknown): number | null {
  const rawId =
    params &&
    typeof params === 'object' &&
    typeof (params as Record<string, unknown>)['id'] === 'string'
      ? (params as Record<string, string>)['id'].trim()
      : '';

  if (!/^\d+$/.test(rawId)) {
    return null;
  }

  const parsed = Number.parseInt(rawId, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function isCacheableSeriesPayload(seriesId: number, payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') {
    return false;
  }

  const item = (payload as Record<string, unknown>)['item'];
  if (!item || typeof item !== 'object') {
    return false;
  }

  const entry = item as Record<string, unknown>;
  return (
    entry['igdbCollectionId'] === seriesId &&
    typeof entry['name'] === 'string' &&
    entry['name'].trim().length > 0 &&
    Array.isArray(entry['games']) &&
    // Entries cached before games carried platforms or release status are fetched again.
    entry['games'].every(
      (game: unknown) =>
        game !== null &&
        typeof game === 'object' &&
        Array.isArray((game as Record<string, unknown>)['platforms']) &&
        'releaseStatus' in game
    )
  );
}

function normalizeTtlSeconds(input: number | undefined, fallback: number): number {
  return Number.isInteger(input) && (input as number) > 0 ? (input as number) : fallback;
}

function getAgeSeconds(updatedAt: string, nowMs: number): number {
  const updatedMs = Date.parse(updatedAt);
  if (!Number.isFinite(updatedMs)) {
    return Number.POSITIVE_INFINITY;
  }

  return Math.max(0, (nowMs - updatedMs) / 1000);
}

async function safeReadJson(response: Response): Promise<unknown> {
  try {
    return await response.clone().json();
  } catch {
    return null;
  }
}

async function cancelResponseBody(response: Response): Promise<void> {
  if (!response.body) {
    return;
  }

  try {
    await response.body.cancel();
  } catch {
    // Ignore cancel errors because cancellation is best-effort cleanup.
  }
}

async function fetchSeriesFromWorker(seriesId: number): Promise<Response> {
  return fetchMetadataPathFromWorker(`/v1/series/${String(seriesId)}`);
}
