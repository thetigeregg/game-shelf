import type { Pool, QueryResult, QueryResultRow } from 'pg';
import { rebuildFeedScores } from './feed-scoring.js';
import { PopularityRepository } from './repository.js';
import {
  createProviderLimiter,
  type ProviderLimiter,
  parseRetryAfterSeconds,
  ProviderThrottleError,
} from '../provider-rate-limit.js';
import { resolveOutboundRateLimit } from '../rate-limit.js';
import {
  deriveSteamAppIdFromWebsites,
  normalizeIgdbWebsites,
} from '../../../shared/igdb-websites-normalization.mjs';
import type { NormalizedWebsite } from '../../../shared/igdb-websites-normalization.mjs';

const IGDB_GAME_BATCH_SIZE = 100;
const SIGNAL_UPSERT_BATCH_SIZE = 500;
const GAME_INSERT_BATCH_SIZE = 250;
const POPULARITY_INGEST_LOCK_NAMESPACE = 77411;
const POPULARITY_INGEST_LOCK_KEY = 1;
const IGDB_RATE_LIMIT_COOLDOWN_FALLBACK_MS = 60_000;
// Kept so a later feed can rank games by how their popularity changes over time.
const HISTORY_RETENTION_DAYS = 90;
const SOURCE_NAME_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

/**
 * A rate-limited run is retried once IGDB's cooldown ends, up to this many times
 * in a row; after that the regular interval takes over.
 */
export const MAX_THROTTLED_RETRIES = 5;

/** When to retry a run, or null when the regular interval should take over. */
export function throttledRetryDelayMs(
  summary: PopularityIngestSummary,
  retriesSoFar: number
): number | null {
  if (summary.retryAfterSeconds === null || retriesSoFar >= MAX_THROTTLED_RETRIES) {
    return null;
  }
  return (summary.retryAfterSeconds + 1) * 1000;
}

interface Queryable {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[]
  ): Promise<QueryResult<T>>;
}

interface PopularityTypeItem {
  id: number;
}

interface PopularityPrimitiveItem {
  gameId: string;
  popularityType: number;
  value: number;
  /** When IGDB computed the value; a repeated fetch can return an old one. */
  calculatedAt: string | null;
}

interface SourceNameCache {
  values: ReadonlyMap<number, string>;
  expiresAtMs: number;
}

interface RawIgdbGame {
  id?: unknown;
  name?: unknown;
  summary?: unknown;
  storyline?: unknown;
  rating?: unknown;
  total_rating_count?: unknown;
  hypes?: unknown;
  first_release_date?: unknown;
  parent_game?: unknown;
  version_parent?: unknown;
  game_type?: {
    type?: unknown;
  } | null;
  cover?: {
    image_id?: unknown;
  } | null;
  platforms?: Array<{
    id?: unknown;
    name?: unknown;
  }> | null;
  genres?: Array<{ name?: unknown }> | null;
  collections?: Array<{ name?: unknown }> | null;
  franchises?: Array<{ name?: unknown }> | null;
  similar_games?: Array<unknown> | null;
  involved_companies?: Array<{
    developer?: unknown;
    publisher?: unknown;
    company?: { name?: unknown } | null;
  }> | null;
  websites?: unknown;
}

interface WorkerGamePlatformOption {
  id: number;
  name: string;
}

interface WorkerGameItem {
  igdbGameId: string;
  /** Stored fields to remove because IGDB no longer has a value for them. */
  clearedFields: string[];
  title: string;
  summary: string | null;
  storyline: string | null;
  coverUrl: string | null;
  releaseDate: string | null;
  releaseYear: number | null;
  rating: number | null;
  totalRatingCount: number | null;
  hypes: number | null;
  parentGame: string | null;
  versionParent: string | null;
  gameType: string | null;
  platformOptions: WorkerGamePlatformOption[];
  platforms: string[];
  genres: string[];
  collections: string[];
  franchises: string[];
  similarGameIds: string[];
  developers: string[];
  publishers: string[];
  websites: NormalizedWebsite[];
  steamAppId: number | null;
}

interface ExistingGamePlatformRow extends QueryResultRow {
  igdb_game_id: string;
  platform_igdb_id: number;
}

interface MissingGamePlatform {
  gameId: string;
  platformId: number;
}

interface ExistingGamePlatform {
  gameId: string;
  platformId: number;
}

interface TwitchTokenResponse {
  access_token?: unknown;
  expires_in?: unknown;
}

export interface PopularityIngestSummary {
  enabled: boolean;
  fetchedTypes: number;
  fetchedSignals: number;
  upsertedSignals: number;
  missingGamesDiscovered: number;
  gamesInserted: number;
  scoresUpdated: number;
  /** Set when IGDB rate-limited the run: seconds until it can be retried. */
  retryAfterSeconds: number | null;
}

export interface PopularityIngestServiceOptions {
  enabled: boolean;
  signalLimit: number;
  sourceTypeIds?: number[];
  twitchClientId: string;
  twitchClientSecret: string;
  requestTimeoutMs: number;
  maxRequestsPerSecond: number;
  limiter?: ProviderLimiter;
}

export class PopularityIngestService {
  private tokenCache: { accessToken: string; expiresAtMs: number } | null = null;
  private readonly limiter: ProviderLimiter;
  private readonly repository: PopularityRepository;
  private websiteTypeCache: SourceNameCache | null = null;

  constructor(
    private readonly pool: Pool,
    private readonly options: PopularityIngestServiceOptions,
    private readonly fetchImpl: typeof fetch = fetch
  ) {
    this.repository = new PopularityRepository(pool);
    this.limiter =
      options.limiter ??
      createProviderLimiter(
        'igdb_popularity',
        {
          ...resolveOutboundRateLimit('igdb_popularity'),
          requestsPerSecond: options.maxRequestsPerSecond,
        },
        { now: () => Date.now() }
      );
  }

  async runOnce(): Promise<PopularityIngestSummary> {
    if (!this.options.enabled) {
      return {
        enabled: false,
        fetchedTypes: 0,
        fetchedSignals: 0,
        upsertedSignals: 0,
        missingGamesDiscovered: 0,
        gamesInserted: 0,
        scoresUpdated: 0,
        retryAfterSeconds: null,
      };
    }

    if (this.limiter.getCooldownRemainingSeconds() > 0) {
      return { ...this.emptyEnabledSummary(), retryAfterSeconds: this.retryAfterSeconds() };
    }
    const lock = await this.repository.withAdvisoryLock({
      namespace: POPULARITY_INGEST_LOCK_NAMESPACE,
      key: POPULARITY_INGEST_LOCK_KEY,
      callback: async (client) => {
        let typeIds: number[];
        try {
          typeIds = await this.resolvePopularityTypeIds();
        } catch (error) {
          if (error instanceof IgdbRateLimitError) {
            return {
              ...this.emptyEnabledSummary(),
              retryAfterSeconds: this.retryAfterSeconds(error),
            };
          }
          throw error;
        }

        if (typeIds.length === 0) {
          return this.emptyEnabledSummary();
        }

        const signalRows: PopularityPrimitiveItem[] = [];
        let rateLimit: IgdbRateLimitError | null = null;
        let fetchedTypeCount = 0;

        for (const typeId of typeIds) {
          let items: PopularityPrimitiveItem[];
          try {
            items = await this.fetchPopularityPrimitives(typeId, this.options.signalLimit);
          } catch (error) {
            if (error instanceof IgdbRateLimitError) {
              rateLimit = error;
              break;
            }
            throw error;
          }
          fetchedTypeCount += 1;
          signalRows.push(...items);
        }

        if (signalRows.length === 0) {
          return {
            enabled: true,
            fetchedTypes: rateLimit ? fetchedTypeCount : typeIds.length,
            fetchedSignals: 0,
            upsertedSignals: 0,
            missingGamesDiscovered: 0,
            gamesInserted: 0,
            scoresUpdated: 0,
            retryAfterSeconds: rateLimit ? this.retryAfterSeconds(rateLimit) : null,
          };
        }

        const dedupedSignals = dedupeSignals(signalRows);
        const fetchedAt = new Date();
        await this.upsertSignals(dedupedSignals, fetchedAt, client);
        await this.pruneSignals(fetchedAt, client);

        const uniqueGameIds = [...new Set(dedupedSignals.map((row) => row.gameId))];
        let gameMap = new Map<string, WorkerGameItem>();
        try {
          gameMap = await this.fetchGamesByIds(uniqueGameIds);
        } catch (error) {
          if (!(error instanceof IgdbRateLimitError)) {
            throw error;
          }
          // Signals are stored and scored; the retry adds the games left out.
          rateLimit ??= error;
        }

        const { existingGamePlatforms, missingGamePlatforms } = await this.partitionGamePlatforms(
          gameMap,
          client
        );
        await this.refreshExistingGames(existingGamePlatforms, gameMap, client);
        const missingGameIds = [...new Set(missingGamePlatforms.map((pair) => pair.gameId))];
        const gamesInserted = await this.insertMissingGames(missingGamePlatforms, gameMap, client);
        const scoresUpdated = await rebuildFeedScores(client, fetchedAt);

        return {
          enabled: true,
          fetchedTypes: fetchedTypeCount,
          fetchedSignals: signalRows.length,
          upsertedSignals: dedupedSignals.length,
          missingGamesDiscovered: missingGameIds.length,
          gamesInserted,
          scoresUpdated,
          retryAfterSeconds: rateLimit ? this.retryAfterSeconds(rateLimit) : null,
        };
      },
    });

    if (!lock.acquired) {
      return this.emptyEnabledSummary();
    }

    return lock.value;
  }

  private async resolvePopularityTypeIds(): Promise<number[]> {
    if (Array.isArray(this.options.sourceTypeIds) && this.options.sourceTypeIds.length > 0) {
      return [
        ...new Set(
          this.options.sourceTypeIds.filter((value) => Number.isInteger(value) && value > 0)
        ),
      ];
    }

    const token = await this.getAccessToken();
    const release = await this.acquireLimiter('popularity types');
    let response: Response;
    try {
      response = await this.fetchWithTimeout('https://api.igdb.com/v4/popularity_types', {
        method: 'POST',
        headers: {
          'Client-ID': this.options.twitchClientId,
          Authorization: `Bearer ${token}`,
          'Content-Type': 'text/plain',
        },
        body: 'fields id; sort id asc; limit 500;',
      });
    } finally {
      release();
    }

    if (response.status === 429) {
      throw this.createIgdbRateLimitError(response, 'popularity types');
    }

    if (!response.ok) {
      throw new Error(`Unable to fetch popularity types (${String(response.status)}).`);
    }

    const payload = (await response.json()) as unknown;
    const items = Array.isArray(payload) ? payload : [];

    return [
      ...new Set(
        items
          .map((item) => {
            const candidate = item as PopularityTypeItem;
            return Number.isInteger(candidate.id) && candidate.id > 0 ? candidate.id : null;
          })
          .filter((value): value is number => value !== null)
      ),
    ];
  }

  private async fetchPopularityPrimitives(
    popularityTypeId: number,
    limit: number
  ): Promise<PopularityPrimitiveItem[]> {
    const token = await this.getAccessToken();
    const release = await this.acquireLimiter(
      `popularity primitives for type ${String(popularityTypeId)}`
    );

    const normalizedLimit = Number.isInteger(limit) ? Math.min(Math.max(limit, 1), 500) : 500;

    let response: Response;
    try {
      response = await this.fetchWithTimeout('https://api.igdb.com/v4/popularity_primitives', {
        method: 'POST',
        headers: {
          'Client-ID': this.options.twitchClientId,
          Authorization: `Bearer ${token}`,
          'Content-Type': 'text/plain',
        },
        body: [
          `where popularity_type = ${String(popularityTypeId)} & game_id != null;`,
          'fields game_id,popularity_type,value,calculated_at;',
          'sort value desc;',
          `limit ${String(normalizedLimit)};`,
        ].join(' '),
      });
    } finally {
      release();
    }

    if (response.status === 429) {
      throw this.createIgdbRateLimitError(
        response,
        `popularity primitives for type ${String(popularityTypeId)}`
      );
    }

    if (!response.ok) {
      throw new Error(
        `Unable to fetch popularity primitives for type ${String(popularityTypeId)} (${String(response.status)}).`
      );
    }

    const payload = (await response.json()) as unknown;
    const items = Array.isArray(payload) ? payload : [];

    return items
      .map((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          return null;
        }

        const value = item as Record<string, unknown>;
        const gameId = normalizeId(value.game_id);
        const parsedType = toPositiveInteger(value.popularity_type);
        const score = toFiniteNumber(value.value);

        if (!gameId || !parsedType || score === null) {
          return null;
        }

        return {
          gameId,
          popularityType: parsedType,
          value: score,
          calculatedAt: toIsoFromUnix(value.calculated_at),
        };
      })
      .filter((item): item is PopularityPrimitiveItem => item !== null);
  }

  private async fetchGamesByIds(gameIds: string[]): Promise<Map<string, WorkerGameItem>> {
    const map = new Map<string, WorkerGameItem>();
    if (gameIds.length === 0) {
      return map;
    }

    const token = await this.getAccessToken();
    const websiteTypeNames = await this.getWebsiteTypeNames(token);

    for (let index = 0; index < gameIds.length; index += IGDB_GAME_BATCH_SIZE) {
      const batch = gameIds.slice(index, index + IGDB_GAME_BATCH_SIZE);
      const release = await this.acquireLimiter('game metadata');
      let response: Response;
      try {
        response = await this.fetchWithTimeout('https://api.igdb.com/v4/games', {
          method: 'POST',
          headers: {
            'Client-ID': this.options.twitchClientId,
            Authorization: `Bearer ${token}`,
            'Content-Type': 'text/plain',
          },
          body: [
            `where id = (${batch.join(',')});`,
            'fields id,name,summary,storyline,rating,total_rating_count,hypes,first_release_date,parent_game,version_parent,game_type.type,cover.image_id,platforms.id,platforms.name,genres.name,collections.name,franchises.name,similar_games,involved_companies.company.name,involved_companies.developer,involved_companies.publisher,websites.type,websites.category,websites.url,websites.trusted;',
            `limit ${String(batch.length)};`,
          ].join(' '),
        });
      } finally {
        release();
      }

      if (response.status === 429) {
        throw this.createIgdbRateLimitError(response, 'game metadata');
      }

      if (!response.ok) {
        throw new Error(`Unable to fetch IGDB game metadata (${String(response.status)}).`);
      }

      const payload = (await response.json()) as unknown;
      const rows = Array.isArray(payload) ? payload : [];

      for (const raw of rows) {
        const normalized = normalizeIgdbGame(raw as RawIgdbGame, {
          websiteTypeNames,
        });
        if (!normalized) {
          continue;
        }
        map.set(normalized.igdbGameId, normalized);
      }
    }

    return map;
  }

  private async upsertSignals(
    rows: PopularityPrimitiveItem[],
    fetchedAt: Date,
    queryable: Queryable
  ): Promise<void> {
    if (rows.length === 0) {
      return;
    }

    for (let offset = 0; offset < rows.length; offset += SIGNAL_UPSERT_BATCH_SIZE) {
      const batch = rows.slice(offset, offset + SIGNAL_UPSERT_BATCH_SIZE);
      // One timestamp for the whole run, so the rows of a type's latest fetch can
      // be told apart from games that have since dropped out of it. A value IGDB
      // gives no calculation time for is taken as current, so a missing
      // calculated_at marks only rows stored before it was fetched.
      await queryable.query(
        `
        WITH incoming AS (
          SELECT
            v.game_id,
            v.popularity_type,
            v.value,
            COALESCE(v.calculated_at, $5::timestamptz) AS calculated_at
          FROM UNNEST($1::text[], $2::integer[], $3::double precision[], $4::timestamptz[])
            AS v(game_id, popularity_type, value, calculated_at)
        ),
        history AS (
          INSERT INTO game_popularity_history (popularity_type, game_id, captured_on, value)
          SELECT
            popularity_type,
            game_id,
            (calculated_at AT TIME ZONE 'UTC')::date,
            value
          FROM incoming
          WHERE (calculated_at AT TIME ZONE 'UTC')::date
            >= ($5::timestamptz AT TIME ZONE 'UTC')::date - $6::integer
          ON CONFLICT (popularity_type, game_id, captured_on)
          DO UPDATE SET value = EXCLUDED.value
          WHERE game_popularity_history.value IS DISTINCT FROM EXCLUDED.value
        )
        INSERT INTO game_popularity (game_id, popularity_type, value, calculated_at, fetched_at)
        SELECT game_id, popularity_type, value, calculated_at, $5::timestamptz
        FROM incoming
        ON CONFLICT (game_id, popularity_type)
        DO UPDATE
          SET value = EXCLUDED.value,
              calculated_at = EXCLUDED.calculated_at,
              fetched_at = EXCLUDED.fetched_at
        `,
        [
          batch.map((row) => row.gameId),
          batch.map((row) => row.popularityType),
          batch.map((row) => row.value),
          batch.map((row) => row.calculatedAt),
          fetchedAt.toISOString(),
          HISTORY_RETENTION_DAYS,
        ]
      );
    }
  }

  private async pruneSignals(now: Date, queryable: Queryable): Promise<void> {
    const params = [now.toISOString(), HISTORY_RETENTION_DAYS];
    await queryable.query(
      `
      DELETE FROM game_popularity_history
      WHERE captured_on < ($1::timestamptz AT TIME ZONE 'UTC')::date - $2::integer
      `,
      params
    );
    await queryable.query(
      `
      DELETE FROM game_popularity
      WHERE fetched_at < $1::timestamptz - make_interval(days => $2::integer)
      `,
      params
    );
  }

  private async partitionGamePlatforms(
    gameMap: Map<string, WorkerGameItem>,
    queryable: Queryable
  ): Promise<{
    existingGamePlatforms: ExistingGamePlatform[];
    missingGamePlatforms: MissingGamePlatform[];
  }> {
    if (gameMap.size === 0) {
      return {
        existingGamePlatforms: [],
        missingGamePlatforms: [],
      };
    }

    const gameIds = [...gameMap.keys()];
    const result = await queryable.query<ExistingGamePlatformRow>(
      `
      SELECT igdb_game_id, platform_igdb_id
      FROM games
      WHERE igdb_game_id = ANY($1::text[])
      `,
      [gameIds]
    );

    const existingPairs = new Set(
      result.rows.map((row) => `${row.igdb_game_id}:${String(row.platform_igdb_id)}`)
    );

    const existingGamePlatforms: ExistingGamePlatform[] = [];
    const missingGamePlatforms: MissingGamePlatform[] = [];
    for (const [gameId, game] of gameMap) {
      for (const platform of game.platformOptions) {
        if (existingPairs.has(`${gameId}:${String(platform.id)}`)) {
          existingGamePlatforms.push({
            gameId,
            platformId: platform.id,
          });
          continue;
        }

        missingGamePlatforms.push({
          gameId,
          platformId: platform.id,
        });
      }
    }

    return {
      existingGamePlatforms,
      missingGamePlatforms,
    };
  }

  private async refreshExistingGames(
    existingGamePlatforms: ExistingGamePlatform[],
    gameMap: Map<string, WorkerGameItem>,
    queryable: Queryable
  ): Promise<void> {
    const pendingRows: Array<{
      igdbGameId: string;
      platformId: number;
      payload: string;
      cleared: string;
    }> = [];
    const serializedPayloads = new Map<string, { payload: string; cleared: string }>();

    for (const pair of existingGamePlatforms) {
      const item = gameMap.get(pair.gameId);
      if (!item) {
        continue;
      }

      let serialized = serializedPayloads.get(pair.gameId);
      if (!serialized) {
        serialized = {
          payload: JSON.stringify(buildGameRefreshPayload(item)),
          cleared: JSON.stringify(item.clearedFields),
        };
        serializedPayloads.set(pair.gameId, serialized);
      }

      pendingRows.push({
        igdbGameId: item.igdbGameId,
        platformId: pair.platformId,
        ...serialized,
      });
    }

    if (pendingRows.length === 0) {
      return;
    }

    for (let offset = 0; offset < pendingRows.length; offset += GAME_INSERT_BATCH_SIZE) {
      const batch = pendingRows.slice(offset, offset + GAME_INSERT_BATCH_SIZE);
      const values: Array<string | number> = [];
      const valueClauses: string[] = [];

      for (let index = 0; index < batch.length; index += 1) {
        const row = batch[index];
        const base = index * 4;
        const gameIdPlaceholder = String(base + 1);
        const platformIdPlaceholder = String(base + 2);
        const payloadPlaceholder = String(base + 3);
        const clearedPlaceholder = String(base + 4);
        valueClauses.push(
          `($${gameIdPlaceholder}, $${platformIdPlaceholder}, $${payloadPlaceholder}::jsonb, $${clearedPlaceholder}::jsonb)`
        );
        values.push(row.igdbGameId, row.platformId, row.payload, row.cleared);
      }

      await queryable.query(
        `
        WITH typed AS (
          SELECT
            v.igdb_game_id::text AS igdb_game_id,
            v.platform_igdb_id::integer AS platform_igdb_id,
            jsonb_strip_nulls(v.payload::jsonb) AS payload,
            ARRAY(SELECT jsonb_array_elements_text(v.cleared::jsonb)) AS cleared
          FROM (
            VALUES ${valueClauses.join(', ')}
          ) AS v(igdb_game_id, platform_igdb_id, payload, cleared)
        ),
        -- Games the user has added to their collection/wishlist own their cover
        -- choice (coverUrl/coverSource/customCoverUrl), which may deliberately
        -- point at TheGamesDB, and their own star rating (rating). Only
        -- discovery-pool rows (never user-curated) get their cover from this
        -- feed. On rows the user doesn't own, rating can only be IGDB's score
        -- from before it moved to igdbRating, so it is dropped, and so are the
        -- IGDB fields it no longer has a value for. Library and wishlist rows
        -- keep theirs.
        merged AS (
          SELECT
            g.igdb_game_id,
            g.platform_igdb_id,
            g.payload AS current_payload,
            CASE
              WHEN COALESCE(g.payload ->> 'listType', '') = 'discovery'
                THEN (g.payload - 'rating' - typed.cleared) || typed.payload
              WHEN COALESCE(g.payload ->> 'listType', '') IN ('collection', 'wishlist')
                THEN g.payload || (typed.payload - '{coverUrl,coverSource,customCoverUrl,rating}'::text[])
              ELSE (g.payload - 'rating' - typed.cleared)
                || (typed.payload - '{coverUrl,coverSource,customCoverUrl}'::text[])
            END AS next_payload
          FROM games AS g
          INNER JOIN typed
            ON g.igdb_game_id = typed.igdb_game_id
           AND g.platform_igdb_id = typed.platform_igdb_id
        )
        UPDATE games AS g
        SET payload = merged.next_payload,
            updated_at = NOW()
        FROM merged
        WHERE g.igdb_game_id = merged.igdb_game_id
          AND g.platform_igdb_id = merged.platform_igdb_id
          AND merged.current_payload IS DISTINCT FROM merged.next_payload
        `,
        values
      );
    }
  }

  private async insertMissingGames(
    missingGamePlatforms: MissingGamePlatform[],
    gameMap: Map<string, WorkerGameItem>,
    queryable: Queryable
  ): Promise<number> {
    const pendingRows: Array<{ igdbGameId: string; platformId: number; payload: string }> = [];

    for (const pair of missingGamePlatforms) {
      const item = gameMap.get(pair.gameId);
      if (!item) {
        continue;
      }

      const platform = item.platformOptions.find((option) => option.id === pair.platformId);
      if (!platform) {
        continue;
      }

      pendingRows.push({
        igdbGameId: item.igdbGameId,
        platformId: platform.id,
        payload: JSON.stringify(buildGamePayload(item, platform)),
      });
    }

    if (pendingRows.length === 0) {
      return 0;
    }

    let inserted = 0;

    for (let offset = 0; offset < pendingRows.length; offset += GAME_INSERT_BATCH_SIZE) {
      const batch = pendingRows.slice(offset, offset + GAME_INSERT_BATCH_SIZE);
      const values: Array<string | number> = [];
      const valueClauses: string[] = [];

      for (let index = 0; index < batch.length; index += 1) {
        const row = batch[index];
        const base = index * 3;
        const gameIdPlaceholder = String(base + 1);
        const platformIdPlaceholder = String(base + 2);
        const payloadPlaceholder = String(base + 3);
        valueClauses.push(
          `($${gameIdPlaceholder}, $${platformIdPlaceholder}, $${payloadPlaceholder}::jsonb, NOW())`
        );
        values.push(row.igdbGameId, row.platformId, row.payload);
      }

      const result = await queryable.query(
        `
        INSERT INTO games (igdb_game_id, platform_igdb_id, payload, updated_at)
        VALUES ${valueClauses.join(', ')}
        ON CONFLICT (igdb_game_id, platform_igdb_id)
        DO NOTHING
        `,
        values
      );

      inserted += result.rowCount ?? 0;
    }

    return inserted;
  }

  private async getAccessToken(): Promise<string> {
    const now = Date.now();

    if (this.tokenCache && this.tokenCache.expiresAtMs > now + 30_000) {
      return this.tokenCache.accessToken;
    }

    const tokenUrl = new URL('https://id.twitch.tv/oauth2/token');
    tokenUrl.searchParams.set('client_id', this.options.twitchClientId);
    tokenUrl.searchParams.set('client_secret', this.options.twitchClientSecret);
    tokenUrl.searchParams.set('grant_type', 'client_credentials');

    const response = await this.fetchWithTimeout(tokenUrl.toString(), {
      method: 'POST',
    });

    if (!response.ok) {
      throw new Error(`Twitch token fetch failed with status ${String(response.status)}`);
    }

    const payload = (await response.json()) as TwitchTokenResponse;
    const accessToken = typeof payload.access_token === 'string' ? payload.access_token.trim() : '';
    const expiresIn = toFiniteNumber(payload.expires_in) ?? 0;

    if (accessToken.length === 0) {
      throw new Error('Twitch token response did not include access_token');
    }

    this.tokenCache = {
      accessToken,
      expiresAtMs: now + Math.max(60_000, Math.trunc(expiresIn * 1000)),
    };

    return accessToken;
  }

  private async getWebsiteTypeNames(token: string): Promise<ReadonlyMap<number, string>> {
    const cached = this.websiteTypeCache;
    const now = Date.now();
    if (cached && cached.expiresAtMs > now) {
      return cached.values;
    }

    const values = await this.fetchNameMap({
      token,
      url: 'https://api.igdb.com/v4/website_types',
      fields: 'fields id,type; limit 500;',
      valueKey: 'type',
    });
    this.websiteTypeCache = {
      values,
      expiresAtMs: now + SOURCE_NAME_CACHE_TTL_MS,
    };
    return values;
  }

  private async fetchWithTimeout(url: string, options: RequestInit): Promise<Response> {
    const timeoutMs = Math.max(1_000, this.options.requestTimeoutMs);
    const controller = new AbortController();
    const timeoutId = setTimeout(() => {
      controller.abort();
    }, timeoutMs);

    try {
      return await this.fetchImpl(url, {
        ...options,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeoutId);
    }
  }

  private async fetchNameMap(params: {
    token: string;
    url: string;
    fields: string;
    valueKey: 'name' | 'type';
  }): Promise<ReadonlyMap<number, string>> {
    const release = await this.acquireLimiter('source metadata');
    let response: Response;
    try {
      response = await this.fetchWithTimeout(params.url, {
        method: 'POST',
        headers: {
          'Client-ID': this.options.twitchClientId,
          Authorization: `Bearer ${params.token}`,
          'Content-Type': 'text/plain',
        },
        body: params.fields,
      });
    } finally {
      release();
    }

    if (response.status === 429) {
      throw this.createIgdbRateLimitError(response, 'source metadata');
    }

    if (!response.ok) {
      return new Map();
    }

    const payload = (await response.json()) as unknown;
    const rows = Array.isArray(payload) ? payload : [];
    const values = new Map<number, string>();

    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        continue;
      }

      const id = toPositiveInteger((row as { id?: unknown }).id);
      const value = (row as { name?: unknown; type?: unknown })[params.valueKey];
      if (!id || typeof value !== 'string' || value.trim().length === 0) {
        continue;
      }

      values.set(id, value.trim());
    }

    return values;
  }

  private emptyEnabledSummary(): PopularityIngestSummary {
    return {
      enabled: true,
      fetchedTypes: 0,
      fetchedSignals: 0,
      upsertedSignals: 0,
      missingGamesDiscovered: 0,
      gamesInserted: 0,
      scoresUpdated: 0,
      retryAfterSeconds: null,
    };
  }

  private retryAfterSeconds(error?: IgdbRateLimitError): number {
    return Math.max(
      1,
      this.limiter.getCooldownRemainingSeconds(),
      error ? Math.ceil(error.retryAfterMs / 1000) : 0
    );
  }

  private createIgdbRateLimitError(response: Response, operation: string): IgdbRateLimitError {
    const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
    const normalizedRetryAfterMs = Math.max(
      1_000,
      retryAfterMs ?? IGDB_RATE_LIMIT_COOLDOWN_FALLBACK_MS
    );
    const retryAfterSeconds =
      parseRetryAfterSeconds(response.headers.get('retry-after'), Date.now(), {
        ...resolveOutboundRateLimit('igdb_popularity'),
      }) ?? Math.ceil(normalizedRetryAfterMs / 1000);
    this.limiter.applyCooldown(retryAfterSeconds, 'upstream_429');
    return new IgdbRateLimitError(operation, normalizedRetryAfterMs);
  }

  private async acquireLimiter(operation: string): Promise<() => void> {
    try {
      const lease = await this.limiter.acquire();
      return lease.release;
    } catch (error) {
      if (error instanceof ProviderThrottleError) {
        throw new IgdbRateLimitError(operation, error.retryAfterSeconds * 1000);
      }
      throw error;
    }
  }
}

class IgdbRateLimitError extends Error {
  constructor(
    operation: string,
    readonly retryAfterMs: number
  ) {
    super(
      `IGDB rate limited while fetching ${operation}; retry after approximately ${String(retryAfterMs)}ms.`
    );
    this.name = 'IgdbRateLimitError';
  }
}

function dedupeSignals(rows: PopularityPrimitiveItem[]): PopularityPrimitiveItem[] {
  const byKey = new Map<string, PopularityPrimitiveItem>();

  for (const row of rows) {
    const key = `${row.gameId}:${String(row.popularityType)}`;
    const existing = byKey.get(key);
    if (!existing || row.value > existing.value) {
      byKey.set(key, row);
    }
  }

  return [...byKey.values()];
}

/**
 * Stored fields that only IGDB sets, by the IGDB field they come from. When
 * IGDB no longer has a value (a game delayed to TBA loses its date, a wrong
 * parent link is removed), a refresh clears the stored one instead of keeping
 * it forever. The feeds also read a date stored as firstReleaseDate.
 */
const IGDB_CLEARABLE_FIELDS: ReadonlyArray<[keyof RawIgdbGame, readonly string[]]> = [
  ['first_release_date', ['releaseDate', 'releaseYear', 'first_release_date', 'firstReleaseDate']],
  ['hypes', ['hypes']],
  ['parent_game', ['parent_game', 'parentGame']],
  ['version_parent', ['version_parent', 'versionParent']],
];

/**
 * IGDB leaves out fields it has no value for. Only those count as cleared: a
 * value that is present but can't be parsed (a date before 1970 is negative)
 * keeps what is stored.
 */
function clearedIgdbFields(raw: RawIgdbGame): string[] {
  return IGDB_CLEARABLE_FIELDS.flatMap(([field, stored]) =>
    raw[field] === undefined || raw[field] === null ? stored : []
  );
}

function normalizeIgdbGame(
  raw: RawIgdbGame,
  options?: {
    websiteTypeNames?: ReadonlyMap<number, string> | null;
  }
): WorkerGameItem | null {
  const igdbGameId = normalizeId(raw.id);
  if (!igdbGameId) {
    return null;
  }

  const title =
    typeof raw.name === 'string' && raw.name.trim().length > 0 ? raw.name.trim() : 'Unknown title';

  const platformOptions = Array.isArray(raw.platforms)
    ? raw.platforms
        .map((platform) => {
          const id = toPositiveInteger(platform.id);
          const name = typeof platform.name === 'string' ? platform.name.trim() : '';

          if (!id || name.length === 0) {
            return null;
          }

          return { id, name };
        })
        .filter((item): item is WorkerGamePlatformOption => item !== null)
    : [];

  const platforms = platformOptions.map((platform) => platform.name);
  const websites = normalizeIgdbWebsites(
    {
      websites: raw.websites,
    },
    {
      websiteTypeNames: options?.websiteTypeNames ?? null,
    }
  );

  return {
    igdbGameId,
    title,
    summary: normalizeOptionalText(raw.summary),
    storyline: normalizeOptionalText(raw.storyline),
    coverUrl: buildCoverUrl(raw.cover?.image_id),
    clearedFields: clearedIgdbFields(raw),
    releaseDate: toIsoFromUnix(raw.first_release_date),
    releaseYear: toReleaseYear(raw.first_release_date),
    rating: toFiniteNumber(raw.rating),
    totalRatingCount: toFiniteNumber(raw.total_rating_count),
    hypes: toFiniteNumber(raw.hypes),
    parentGame: normalizeId(raw.parent_game),
    versionParent: normalizeId(raw.version_parent),
    gameType: normalizeGameType(raw.game_type?.type),
    platformOptions,
    platforms,
    genres: normalizeNamedList(raw.genres),
    collections: normalizeNamedList(raw.collections),
    franchises: normalizeNamedList(raw.franchises),
    similarGameIds: normalizeSimilarGameIds(raw.similar_games),
    developers: normalizeCompanyRole(raw.involved_companies, 'developer'),
    publishers: normalizeCompanyRole(raw.involved_companies, 'publisher'),
    websites,
    steamAppId: deriveSteamAppIdFromWebsites(websites),
  };
}

function buildGamePayload(
  item: WorkerGameItem,
  platform: WorkerGamePlatformOption
): Record<string, unknown> {
  return {
    igdbGameId: item.igdbGameId,
    externalId: item.igdbGameId,
    title: item.title,
    summary: item.summary,
    storyline: item.storyline,
    coverUrl: item.coverUrl,
    platform: platform.name,
    platformIgdbId: platform.id,
    platforms: item.platforms.length > 0 ? item.platforms : [platform.name],
    platformOptions: [{ id: platform.id, name: platform.name }],
    releaseDate: item.releaseDate,
    releaseYear: item.releaseYear,
    first_release_date: toUnixFromIso(item.releaseDate),
    igdbRating: item.rating,
    total_rating_count: item.totalRatingCount,
    totalRatingCount: item.totalRatingCount,
    hypes: item.hypes,
    parent_game: item.parentGame,
    parentGame: item.parentGame,
    version_parent: item.versionParent,
    versionParent: item.versionParent,
    gameType: item.gameType ?? 'main_game',
    genres: item.genres,
    collections: item.collections,
    franchises: item.franchises,
    similarGameIgdbIds: item.similarGameIds,
    developers: item.developers,
    publishers: item.publishers,
    websites: item.websites,
    steamAppId: item.steamAppId,
  };
}

/**
 * IGDB's community score goes in `igdbRating`, never `rating`: on library and
 * wishlist rows `rating` is the user's own 1-5 star rating, and this payload is
 * merged over the stored one.
 */
function buildGameRefreshPayload(item: WorkerGameItem): Record<string, unknown> {
  return {
    title: item.title,
    coverUrl: item.coverUrl,
    releaseDate: item.releaseDate,
    releaseYear: item.releaseYear,
    first_release_date: toUnixFromIso(item.releaseDate),
    igdbRating: item.rating,
    total_rating_count: item.totalRatingCount,
    totalRatingCount: item.totalRatingCount,
    hypes: item.hypes,
    parent_game: item.parentGame,
    parentGame: item.parentGame,
    version_parent: item.versionParent,
    versionParent: item.versionParent,
    gameType: item.gameType ?? 'main_game',
    websites: item.websites,
    steamAppId: item.steamAppId,
  };
}

function toPositiveInteger(value: unknown): number | null {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number.parseInt(value, 10)
        : Number.NaN;

  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function normalizeId(value: unknown): string | null {
  const parsed = toPositiveInteger(value);
  return parsed ? String(parsed) : null;
}

function toFiniteNumber(value: unknown): number | null {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number.parseFloat(value)
        : Number.NaN;

  return Number.isFinite(parsed) ? parsed : null;
}

function toIsoFromUnix(value: unknown): string | null {
  const unix = toPositiveInteger(value);
  if (!unix) {
    return null;
  }

  const date = new Date(unix * 1000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function toReleaseYear(value: unknown): number | null {
  const iso = toIsoFromUnix(value);
  if (!iso) {
    return null;
  }
  return new Date(iso).getUTCFullYear();
}

function toUnixFromIso(iso: string | null): number | null {
  if (!iso) {
    return null;
  }

  const timestampMs = Date.parse(iso);
  return Number.isFinite(timestampMs) ? Math.trunc(timestampMs / 1000) : null;
}

function normalizeGameType(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const normalized = value.trim().toLowerCase().replace(/\s+/g, '_');
  return normalized.length > 0 ? normalized : null;
}

function normalizeOptionalText(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeNamedList(items: Array<{ name?: unknown }> | null | undefined): string[] {
  if (!Array.isArray(items)) {
    return [];
  }
  return Array.from(
    new Set(
      items
        .map((item) => (typeof item.name === 'string' ? item.name.trim() : ''))
        .filter((name) => name.length > 0)
    )
  );
}

function normalizeSimilarGameIds(items: Array<unknown> | null | undefined): string[] {
  if (!Array.isArray(items)) {
    return [];
  }
  return Array.from(
    new Set(items.map((item) => normalizeId(item)).filter((id): id is string => id !== null))
  );
}

function normalizeCompanyRole(
  items:
    | Array<{ developer?: unknown; publisher?: unknown; company?: { name?: unknown } | null }>
    | null
    | undefined,
  role: 'developer' | 'publisher'
): string[] {
  if (!Array.isArray(items)) {
    return [];
  }
  return Array.from(
    new Set(
      items
        .filter((item) => Boolean(item[role]))
        .map((item) => (typeof item.company?.name === 'string' ? item.company.name.trim() : ''))
        .filter((name) => name.length > 0)
    )
  );
}

function buildCoverUrl(imageId: unknown): string | null {
  if (typeof imageId !== 'string') {
    return null;
  }

  const trimmed = imageId.trim();
  if (trimmed.length === 0) {
    return null;
  }

  return `https://images.igdb.com/igdb/image/upload/t_cover_big/${trimmed}.jpg`;
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) {
    return null;
  }

  const trimmed = headerValue.trim();
  if (trimmed.length === 0) {
    return null;
  }

  if (/^\d+$/.test(trimmed)) {
    return Number.parseInt(trimmed, 10) * 1000;
  }

  const retryAtMs = Date.parse(trimmed);
  if (!Number.isFinite(retryAtMs)) {
    return null;
  }

  return Math.max(0, retryAtMs - Date.now());
}
