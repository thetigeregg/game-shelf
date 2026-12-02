import type { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import { BackgroundJobRepository } from '../background-jobs.js';
import {
  buildDiscoveryEnrichmentSelectionParams,
  LIST_DISCOVERY_ROWS_MISSING_ENRICHMENT_SQL,
} from './discovery-enrichment-query.js';
import { parseDiscoveryGameKeys } from '../discovery-game-keys.js';
import type { DiscoveryEnrichmentSelectionOptions } from './discovery-enrichment-query.js';
import {
  DEFAULT_REBUILD_INTERVAL_HOURS,
  repeatHistoryTiming,
  RepeatHistoryTiming,
} from './history.js';
import { normalizeDbGameRow } from './normalize.js';
import { parseRecommendationRuntimeMode } from './runtime.js';
import { buildGameKey } from './semantic.js';
import {
  buildHistoryUpsertBatch,
  buildRecommendationLanesInsertBatch,
  buildRecommendationsInsertBatch,
  buildSimilarityInsertBatch,
  chunkItems,
} from './batch-sql.js';
import {
  DISCOVERY_RECOMMENDATION_ALLOWED_STATUSES,
  DiscoverySource,
  GameEmbeddingUpsertInput,
  GameStatus,
  NormalizedGameRecord,
  RankedRecommendationItem,
  RecommendationHistoryEntry,
  RecommendationLaneCollection,
  RecommendationLaneKey,
  RecommendationPageInfo,
  RecommendationRebuildQueueReason,
  RecommendationRunSummary,
  RecommendationRuntimeMode,
  RecommendationScoreComponents,
  RecommendationTarget,
  SimilarityEdge,
  StoredGameEmbedding,
} from './types.js';

interface Queryable {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[]
  ): Promise<QueryResult<T>>;
}

interface RecommendationRow extends QueryResultRow {
  rank: number;
  igdb_game_id: string;
  platform_igdb_id: number;
  score_total: string | number;
  score_components: RecommendationScoreComponents;
  explanations: RankedRecommendationItem['explanations'];
}

interface LaneRow extends QueryResultRow {
  lane: RecommendationLaneKey;
  rank: number;
  igdb_game_id: string;
  platform_igdb_id: number;
  score_total: string | number;
  score_components: RecommendationScoreComponents;
  explanations: RankedRecommendationItem['explanations'];
}

interface RunRow extends QueryResultRow {
  id: number;
  target: RecommendationTarget;
  status: RecommendationRunSummary['status'];
  settings_hash: string;
  input_hash: string;
  started_at: string;
  finished_at: string | null;
  error: string | null;
}

interface SimilarityRow extends QueryResultRow {
  similar_igdb_game_id: string;
  similar_platform_igdb_id: number;
  similarity: string | number;
  reasons: SimilarityEdge['reasons'];
}

interface EmbeddingRow extends QueryResultRow {
  igdb_game_id: string;
  platform_igdb_id: number;
  embedding: string | number[];
  embedding_model: string;
  source_hash: string;
  created_at: string;
  updated_at: string;
}

interface HistoryRow extends QueryResultRow {
  igdb_game_id: string;
  platform_igdb_id: number;
  recommendation_count: number;
  last_recommended_at: string;
}

interface DiscoveryUpdatedAtRow extends QueryResultRow {
  updated_at: string;
}
interface SettingRow extends QueryResultRow {
  setting_value: string;
}

interface DiscoveryGameRow extends QueryResultRow {
  igdb_game_id: string;
  platform_igdb_id: number;
  payload: unknown;
}

/**
 * Recommendation history upsert. A game counts as recommended again at most
 * once per minIncrementHours, so manual or back-to-back rebuilds don't stack
 * penalties. The stored count fades with the same half-life the service applies
 * when it reads history, before this sighting is added; otherwise a rested game
 * would be written as its full lifetime count plus one. The exponent is capped
 * so very old rows don't underflow float8: 0.5^60 rounds any count to zero.
 */
function buildHistoryUpsertSql(
  sqlValues: string,
  params: { minIncrementSeconds: string; halfLifeSeconds: string }
): string {
  const recent = `recommendation_history.last_recommended_at > NOW() - make_interval(secs => ${params.minIncrementSeconds}::float8)`;
  const decayedCount = `ROUND(recommendation_history.recommendation_count * POWER(0.5::float8, LEAST(60, EXTRACT(EPOCH FROM (NOW() - recommendation_history.last_recommended_at))::float8 / ${params.halfLifeSeconds}::float8)))::integer`;
  return `INSERT INTO recommendation_history (target, runtime_mode, igdb_game_id, platform_igdb_id, recommendation_count, last_recommended_at) VALUES ${sqlValues} ON CONFLICT (target, runtime_mode, igdb_game_id, platform_igdb_id) DO UPDATE SET recommendation_count = CASE WHEN ${recent} THEN recommendation_history.recommendation_count ELSE ${decayedCount} + 1 END, last_recommended_at = CASE WHEN ${recent} THEN recommendation_history.last_recommended_at ELSE NOW() END`;
}

/** A row's discovery sources as a JSON array, including rows from before discoverySources. */
const CURRENT_DISCOVERY_SOURCES_SQL = `(CASE
  WHEN jsonb_typeof(games.payload->'discoverySources') = 'array' THEN games.payload->'discoverySources'
  WHEN COALESCE(games.payload->>'listType', '') = 'discovery' AND games.payload ? 'discoverySource'
    THEN jsonb_build_array(games.payload->'discoverySource')
  ELSE '[]'::jsonb
END)`;

const RECOMMENDATION_LOCK_NAMESPACE = 77191;
const MAX_RECOMMENDATION_PAGE_OFFSET = 1000;

export class RecommendationRepository {
  private readonly backgroundJobs: BackgroundJobRepository;

  constructor(private readonly pool: Pool) {
    this.backgroundJobs = new BackgroundJobRepository(pool);
  }

  async withAdvisoryLock<T>(params: {
    namespace: number;
    key: number;
    callback: (client: PoolClient) => Promise<T>;
  }): Promise<{ acquired: true; value: T } | { acquired: false }> {
    const client = await this.pool.connect();
    let acquired = false;

    try {
      const lockResult = await client.query<{ acquired: boolean }>(
        'SELECT pg_try_advisory_lock($1, $2) AS acquired',
        [params.namespace, params.key]
      );

      acquired = lockResult.rows[0]?.acquired ?? false;

      if (!acquired) {
        return { acquired: false };
      }

      const value = await params.callback(client);
      return { acquired: true, value };
    } finally {
      if (acquired) {
        await client.query('SELECT pg_advisory_unlock($1, $2)', [params.namespace, params.key]);
      }
      client.release();
    }
  }

  async withTargetLock<T>(
    target: RecommendationTarget,
    callback: (client: PoolClient) => Promise<T>
  ): Promise<{ acquired: true; value: T } | { acquired: false }> {
    const targetKey = target === 'BACKLOG' ? 1 : target === 'WISHLIST' ? 2 : 3;
    return this.withAdvisoryLock({
      namespace: RECOMMENDATION_LOCK_NAMESPACE,
      key: targetKey,
      callback,
    });
  }

  async getDiscoveryPoolLatestUpdatedAt(
    params: {
      queryable?: Queryable;
      source?: DiscoverySource;
    } = {}
  ): Promise<string | null> {
    const queryable = params.queryable ?? this.pool;
    const whereSource =
      params.source !== undefined
        ? ` AND ${CURRENT_DISCOVERY_SOURCES_SQL.replaceAll('games.', '')} ? $1`
        : '';
    const values: unknown[] = [];
    if (params.source !== undefined) {
      values.push(params.source);
    }

    const result = await queryable.query<DiscoveryUpdatedAtRow>(
      `
      SELECT updated_at
      FROM games
      WHERE COALESCE(payload->>'listType', '') = 'discovery'
      ${whereSource}
      ORDER BY updated_at DESC
      LIMIT 1
      `,
      values
    );

    if (result.rowCount === 0) {
      return null;
    }

    return result.rows[0].updated_at;
  }

  async upsertDiscoveryGames(params: {
    client: Queryable;
    rows: Array<{
      igdbGameId: string;
      platformIgdbId: number;
      payload: Record<string, unknown>;
    }>;
  }): Promise<void> {
    if (params.rows.length === 0) {
      return;
    }

    for (const row of params.rows) {
      await params.client.query(
        `
        INSERT INTO games (igdb_game_id, platform_igdb_id, payload, updated_at)
        VALUES ($1, $2, $3::jsonb, NOW())
        ON CONFLICT (igdb_game_id, platform_igdb_id)
        DO UPDATE
          -- Fields the popularity ingest owns stay, so a claimed popularity row
          -- keeps feeding the Trending/Upcoming/Recent lists. The sources merge,
          -- so a game in two feeds counts for both.
          SET payload = EXCLUDED.payload || jsonb_strip_nulls(
                jsonb_build_object(
                  'coverUrl', games.payload->'coverUrl',
                  'releaseDate', games.payload->'releaseDate',
                  'first_release_date', games.payload->'first_release_date',
                  'igdbRating', games.payload->'igdbRating',
                  'total_rating_count', games.payload->'total_rating_count',
                  'totalRatingCount', games.payload->'totalRatingCount',
                  'hypes', games.payload->'hypes',
                  'follows', games.payload->'follows',
                  'parent_game', games.payload->'parent_game',
                  'parentGame', games.payload->'parentGame',
                  'version_parent', games.payload->'version_parent',
                  'versionParent', games.payload->'versionParent',
                  'gameType', games.payload->'gameType'
                )
              ) || jsonb_build_object(
                'discoverySources',
                (
                  SELECT COALESCE(jsonb_agg(DISTINCT source ORDER BY source), '[]'::jsonb)
                  FROM jsonb_array_elements_text(
                    ${CURRENT_DISCOVERY_SOURCES_SQL} || COALESCE(EXCLUDED.payload->'discoverySources', '[]'::jsonb)
                  ) AS source
                )
              ) || jsonb_strip_nulls(
                jsonb_build_object(
                  'hltbMainHours', games.payload->'hltbMainHours',
                  'hltbMainExtraHours', games.payload->'hltbMainExtraHours',
                  'hltbCompletionistHours', games.payload->'hltbCompletionistHours',
                  'reviewSource', games.payload->'reviewSource',
                  'reviewScore', games.payload->'reviewScore',
                  'metacriticScore', games.payload->'metacriticScore',
                  'metacriticUrl', games.payload->'metacriticUrl',
                  'reviewUrl', games.payload->'reviewUrl',
                  'steamAppId', games.payload->'steamAppId',
                  'steamEnrichmentStatus', games.payload->'steamEnrichmentStatus',
                  'steamEnrichedAt', games.payload->'steamEnrichedAt',
                  'priceSource', games.payload->'priceSource',
                  'priceFetchedAt', games.payload->'priceFetchedAt',
                  'priceAmount', games.payload->'priceAmount',
                  'priceCurrency', games.payload->'priceCurrency',
                  'priceRegularAmount', games.payload->'priceRegularAmount',
                  'priceDiscountPercent', games.payload->'priceDiscountPercent',
                  'priceIsFree', games.payload->'priceIsFree',
                  'priceUrl', games.payload->'priceUrl'
                ) || jsonb_build_object(
                  'steamPriceCountry', games.payload->'steamPriceCountry',
                  'steamPriceFetchedAt', games.payload->'steamPriceFetchedAt',
                  'steamPriceSource', games.payload->'steamPriceSource',
                  'steamPriceUrl', games.payload->'steamPriceUrl',
                  'steamPriceAmount', games.payload->'steamPriceAmount',
                  'steamPriceCurrency', games.payload->'steamPriceCurrency',
                  'steamPriceInitialAmount', games.payload->'steamPriceInitialAmount',
                  'steamPriceDiscountPercent', games.payload->'steamPriceDiscountPercent',
                  'steamPriceIsFree', games.payload->'steamPriceIsFree',
                  'psPricesSource', games.payload->'psPricesSource',
                  'psPricesFetchedAt', games.payload->'psPricesFetchedAt',
                  'psPricesRegionPath', games.payload->'psPricesRegionPath',
                  'psPricesShow', games.payload->'psPricesShow',
                  'psPricesPlatform', games.payload->'psPricesPlatform',
                  'psPricesUrl', games.payload->'psPricesUrl',
                  'psPricesTitle', games.payload->'psPricesTitle',
                  'psPricesPriceAmount', games.payload->'psPricesPriceAmount',
                  'psPricesPriceCurrency', games.payload->'psPricesPriceCurrency',
                  'psPricesRegularPriceAmount', games.payload->'psPricesRegularPriceAmount',
                  'psPricesDiscountPercent', games.payload->'psPricesDiscountPercent',
                  'psPricesIsFree', games.payload->'psPricesIsFree',
                  'psPricesMatchQueryTitle', games.payload->'psPricesMatchQueryTitle',
                  'psPricesMatchTitle', games.payload->'psPricesMatchTitle',
                  'psPricesMatchConfidence', games.payload->'psPricesMatchConfidence',
                  'psPricesCandidates', games.payload->'psPricesCandidates',
                  'enrichmentRetry', games.payload->'enrichmentRetry'
                ) || jsonb_build_object(
                  'playstationStoreFetchedAt', games.payload->'playstationStoreFetchedAt',
                  'playstationStoreSource', games.payload->'playstationStoreSource',
                  'playstationStoreCountry', games.payload->'playstationStoreCountry',
                  'playstationStoreLanguage', games.payload->'playstationStoreLanguage',
                  'playstationStorePlatform', games.payload->'playstationStorePlatform',
                  'playstationStoreProductId', games.payload->'playstationStoreProductId',
                  'playstationStoreTitle', games.payload->'playstationStoreTitle',
                  'playstationStoreUrl', games.payload->'playstationStoreUrl',
                  'playstationStoreImageUrl', games.payload->'playstationStoreImageUrl',
                  'playstationStorePriceAmount', games.payload->'playstationStorePriceAmount',
                  'playstationStorePriceCurrency', games.payload->'playstationStorePriceCurrency',
                  'playstationStoreRegularPriceAmount', games.payload->'playstationStoreRegularPriceAmount',
                  'playstationStoreDiscountPercent', games.payload->'playstationStoreDiscountPercent',
                  'playstationStoreIsFree', games.payload->'playstationStoreIsFree',
                  'playstationStoreSaleEndsAt', games.payload->'playstationStoreSaleEndsAt',
                  'playstationStoreMatchQueryTitle', games.payload->'playstationStoreMatchQueryTitle',
                  'playstationStoreMatchTitle', games.payload->'playstationStoreMatchTitle',
                  'playstationStoreMatchScore', games.payload->'playstationStoreMatchScore',
                  'playstationStoreMatchConfidence', games.payload->'playstationStoreMatchConfidence',
                  'playstationStoreCandidates', games.payload->'playstationStoreCandidates',
                  'playstationStoreMatchLocked', games.payload->'playstationStoreMatchLocked'
                ) || jsonb_build_object(
                  'nintendoEshopFetchedAt', games.payload->'nintendoEshopFetchedAt',
                  'nintendoEshopSource', games.payload->'nintendoEshopSource',
                  'nintendoEshopCountry', games.payload->'nintendoEshopCountry',
                  'nintendoEshopLanguage', games.payload->'nintendoEshopLanguage',
                  'nintendoEshopPlatform', games.payload->'nintendoEshopPlatform',
                  'nintendoEshopNsuid', games.payload->'nintendoEshopNsuid',
                  'nintendoEshopTitle', games.payload->'nintendoEshopTitle',
                  'nintendoEshopUrl', games.payload->'nintendoEshopUrl',
                  'nintendoEshopImageUrl', games.payload->'nintendoEshopImageUrl',
                  'nintendoEshopPriceAmount', games.payload->'nintendoEshopPriceAmount',
                  'nintendoEshopPriceCurrency', games.payload->'nintendoEshopPriceCurrency',
                  'nintendoEshopRegularPriceAmount', games.payload->'nintendoEshopRegularPriceAmount',
                  'nintendoEshopDiscountPercent', games.payload->'nintendoEshopDiscountPercent',
                  'nintendoEshopIsFree', games.payload->'nintendoEshopIsFree',
                  'nintendoEshopSaleEndsAt', games.payload->'nintendoEshopSaleEndsAt',
                  'nintendoEshopMatchQueryTitle', games.payload->'nintendoEshopMatchQueryTitle',
                  'nintendoEshopMatchTitle', games.payload->'nintendoEshopMatchTitle',
                  'nintendoEshopMatchScore', games.payload->'nintendoEshopMatchScore',
                  'nintendoEshopMatchConfidence', games.payload->'nintendoEshopMatchConfidence',
                  'nintendoEshopCandidates', games.payload->'nintendoEshopCandidates',
                  'nintendoEshopMatchLocked', games.payload->'nintendoEshopMatchLocked'
                )
              ),
              updated_at = NOW()
        WHERE COALESCE(games.payload->>'listType', '') IN ('discovery', '')
          AND games.payload IS DISTINCT FROM EXCLUDED.payload
        `,
        [row.igdbGameId, row.platformIgdbId, JSON.stringify(row.payload)]
      );
    }
  }

  async pruneDiscoveryGames(params: { client: Queryable; keepKeys: string[] }): Promise<void> {
    await params.client.query(
      `
      DELETE FROM games
      WHERE COALESCE(payload->>'listType', '') = 'discovery'
        AND NOT (igdb_game_id || '::' || platform_igdb_id::text = ANY($1::text[]))
      `,
      [params.keepKeys]
    );
  }

  async pruneDiscoveryGamesBySource(params: {
    client: Queryable;
    source: DiscoverySource;
    keepKeys: string[];
  }): Promise<void> {
    // Rows this source no longer wants lose only this source. A row left with
    // no source is deleted, unless the popularity feeds track the game: then it
    // goes back to being a popularity row, so those lists don't lose it.
    await params.client.query(
      `
      WITH dropped AS (
        SELECT igdb_game_id, platform_igdb_id,
               ${CURRENT_DISCOVERY_SOURCES_SQL.replaceAll('games.', '')} - $1::text AS remaining
        FROM games
        WHERE COALESCE(payload->>'listType', '') = 'discovery'
          AND ${CURRENT_DISCOVERY_SOURCES_SQL.replaceAll('games.', '')} ? $1
          AND NOT (igdb_game_id || '::' || platform_igdb_id::text = ANY($2::text[]))
      ),
      relabelled AS (
        UPDATE games AS g
        SET payload = g.payload || jsonb_build_object(
              'discoverySources', d.remaining,
              'discoverySource', d.remaining->>0
            ),
            updated_at = NOW()
        FROM dropped AS d
        WHERE g.igdb_game_id = d.igdb_game_id AND g.platform_igdb_id = d.platform_igdb_id
          AND jsonb_array_length(d.remaining) > 0
      ),
      released AS (
        UPDATE games AS g
        SET payload = g.payload - '{listType,discoverySource,discoverySources,discoverySourceScore}'::text[],
            updated_at = NOW()
        FROM dropped AS d
        WHERE g.igdb_game_id = d.igdb_game_id AND g.platform_igdb_id = d.platform_igdb_id
          AND jsonb_array_length(d.remaining) = 0
          AND EXISTS (SELECT 1 FROM game_popularity AS p WHERE p.game_id = g.igdb_game_id)
      )
      DELETE FROM games AS g
      USING dropped AS d
      WHERE g.igdb_game_id = d.igdb_game_id AND g.platform_igdb_id = d.platform_igdb_id
        AND jsonb_array_length(d.remaining) = 0
        AND NOT EXISTS (SELECT 1 FROM game_popularity AS p WHERE p.game_id = g.igdb_game_id)
      `,
      [params.source, params.keepKeys]
    );
  }

  async listNormalizedGames(queryable: Queryable = this.pool): Promise<NormalizedGameRecord[]> {
    const result = await queryable.query<{
      igdb_game_id: string;
      platform_igdb_id: number;
      payload: unknown;
    }>('SELECT igdb_game_id, platform_igdb_id, payload FROM games');

    const normalized: NormalizedGameRecord[] = [];

    for (const row of result.rows) {
      const parsed = normalizeDbGameRow(row);

      if (!parsed) {
        continue;
      }

      normalized.push(parsed);
    }

    return normalized;
  }

  async listDiscoveryRowsMissingEnrichment(
    limit: number,
    queryable: Queryable = this.pool,
    options?: DiscoveryEnrichmentSelectionOptions
  ): Promise<
    Array<{
      igdbGameId: string;
      platformIgdbId: number;
      payload: Record<string, unknown>;
    }>
  > {
    const params = buildDiscoveryEnrichmentSelectionParams(limit, options);
    const result = await queryable.query<DiscoveryGameRow>(
      LIST_DISCOVERY_ROWS_MISSING_ENRICHMENT_SQL,
      [
        params.normalizedLimit,
        params.maxAttempts,
        params.nowIso,
        params.rearmAfterDays,
        params.rearmMinReleaseYear,
      ]
    );

    return result.rows.map((row) => ({
      igdbGameId: row.igdb_game_id,
      platformIgdbId: row.platform_igdb_id,
      payload:
        row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload)
          ? (row.payload as Record<string, unknown>)
          : {},
    }));
  }

  async listDiscoveryRowsByGameKeys(
    gameKeys: string[],
    queryable: Queryable = this.pool
  ): Promise<
    Array<{
      igdbGameId: string;
      platformIgdbId: number;
      payload: Record<string, unknown>;
    }>
  > {
    const parsedKeys = parseDiscoveryGameKeys(gameKeys);
    if (parsedKeys.length === 0) {
      return [];
    }

    const result = await queryable.query<DiscoveryGameRow>(
      `
      WITH requested_keys AS (
        SELECT DISTINCT *
        FROM UNNEST($1::text[], $2::integer[]) AS requested(igdb_game_id, platform_igdb_id)
      )
      SELECT igdb_game_id, platform_igdb_id, payload
      FROM games
      INNER JOIN requested_keys USING (igdb_game_id, platform_igdb_id)
      WHERE COALESCE(payload->>'listType', '') = 'discovery'
      ORDER BY updated_at DESC
      `,
      [parsedKeys.map((entry) => entry.igdbGameId), parsedKeys.map((entry) => entry.platformIgdbId)]
    );

    return result.rows.map((row) => ({
      igdbGameId: row.igdb_game_id,
      platformIgdbId: row.platform_igdb_id,
      payload:
        row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload)
          ? (row.payload as Record<string, unknown>)
          : {},
    }));
  }

  /**
   * Saves discovery enrichment's result for a game: only what enrichment changed between
   * `previousPayload` (the row as it read it) and `payload`, merged into the row as it is now.
   * Its lookups take seconds, and meanwhile a price refresh, an admin edit or a move to the
   * wishlist may have changed the row; writing the whole payload back would undo those.
   *
   * Nothing is written when a field or retry entry enrichment changes no longer holds the value it
   * read (e.g. an admin saved a manual match meanwhile; the next run starts from the new row), when
   * the game is no longer a discovery game, or when the result changes nothing. Returns whether the
   * row was written.
   */
  async updateGamePayload(params: {
    client?: Queryable;
    igdbGameId: string;
    platformIgdbId: number;
    previousPayload: Record<string, unknown>;
    payload: Record<string, unknown>;
  }): Promise<boolean> {
    const patch = buildDiscoveryEnrichmentPatch(params.previousPayload, params.payload);
    if (patch === null) {
      return false;
    }
    const result = await (params.client ?? this.pool).query(
      `
      WITH current_row AS (
        SELECT payload
        FROM games
        WHERE igdb_game_id = $1
          AND platform_igdb_id = $2
          AND COALESCE(payload->>'listType', '') = 'discovery'
          AND NOT EXISTS (
            SELECT 1
            FROM jsonb_each($4::jsonb) AS expected(key, value)
            WHERE COALESCE(payload->expected.key, 'null'::jsonb) IS DISTINCT FROM expected.value
          )
          AND NOT EXISTS (
            SELECT 1
            FROM jsonb_each($5::jsonb) AS expected(key, value)
            WHERE COALESCE(
              CASE
                WHEN jsonb_typeof(payload->'enrichmentRetry') = 'object'
                  THEN payload->'enrichmentRetry'->expected.key
              END,
              'null'::jsonb
            ) IS DISTINCT FROM expected.value
          )
        FOR UPDATE
      ),
      next_row AS (
        SELECT
          payload,
          CASE
            WHEN cardinality($6::text[]) = 0 THEN payload || $3::jsonb
            -- The retry object without anything left in it is removed, not written as null.
            WHEN merged_retry.value = '{}'::jsonb THEN (payload || $3::jsonb) - 'enrichmentRetry'
            ELSE (payload || $3::jsonb) || jsonb_build_object('enrichmentRetry', merged_retry.value)
          END AS next_payload
        FROM current_row
        CROSS JOIN LATERAL (
          SELECT
            (
              CASE
                WHEN jsonb_typeof(current_row.payload->'enrichmentRetry') = 'object'
                  THEN current_row.payload->'enrichmentRetry'
                ELSE '{}'::jsonb
              END - $6::text[]
            ) || $7::jsonb AS value
        ) AS merged_retry
      )
      UPDATE games AS g
      SET payload = next_row.next_payload, updated_at = NOW()
      FROM next_row
      WHERE g.igdb_game_id = $1
        AND g.platform_igdb_id = $2
        AND next_row.payload IS DISTINCT FROM next_row.next_payload
      `,
      [
        params.igdbGameId,
        params.platformIgdbId,
        JSON.stringify(patch.fields),
        JSON.stringify(patch.expectedFields),
        JSON.stringify(patch.expectedRetryEntries),
        patch.retryKeys,
        JSON.stringify(patch.retryEntries),
      ]
    );
    return (result.rowCount ?? 0) > 0;
  }

  async getRuntimeModeDefault(
    queryable: Queryable = this.pool
  ): Promise<RecommendationRuntimeMode | null> {
    const result = await queryable.query<{ setting_value: string }>(
      'SELECT setting_value FROM settings WHERE setting_key = $1 LIMIT 1',
      ['recommendations.runtime_mode_default']
    );

    const raw = result.rows[0]?.setting_value;
    return parseRecommendationRuntimeMode(raw);
  }

  async getSetting(settingKey: string, queryable: Queryable = this.pool): Promise<string | null> {
    const result = await queryable.query<SettingRow>(
      'SELECT setting_value FROM settings WHERE setting_key = $1 LIMIT 1',
      [settingKey]
    );

    return (result.rowCount ?? 0) > 0 ? (result.rows[0]?.setting_value ?? null) : null;
  }

  async upsertSetting(params: {
    settingKey: string;
    settingValue: string;
    queryable?: Queryable;
  }): Promise<void> {
    const queryable = params.queryable ?? this.pool;
    await queryable.query(
      `
      INSERT INTO settings (setting_key, setting_value, updated_at)
      VALUES ($1, $2, NOW())
      ON CONFLICT (setting_key)
      DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = NOW()
      `,
      [params.settingKey, params.settingValue]
    );
  }

  /**
   * Queues the background enrichment job (HLTB, Metacritic) for the Discovery
   * pool instead of running it inside a rebuild. Its own queue key keeps a
   * waiting scheduled run from swallowing the rebuild-afterwards flag.
   */
  async enqueueDiscoveryEnrichmentAfterPoolChange(): Promise<{ jobId: number; deduped: boolean }> {
    return this.backgroundJobs.enqueue({
      jobType: 'discovery_enrichment_run',
      payload: {
        requestedAt: new Date().toISOString(),
        requestedBy: 'discovery-pool-refresh',
        rebuildDiscoveryAfter: true,
      },
      dedupeKey: 'discovery-enrichment:after-pool-change',
      priority: 95,
      maxAttempts: 3,
    });
  }

  async enqueueRecommendationRebuildJob(params: {
    target: RecommendationTarget;
    force: boolean;
    triggeredBy: 'manual' | 'scheduler' | 'stale-read';
    reason: RecommendationRebuildQueueReason;
  }): Promise<{ jobId: number; deduped: boolean }> {
    const dedupeKey = `recommendations:rebuild:${params.target}:${params.force ? 'force' : 'normal'}`;
    const payload = {
      target: params.target,
      force: params.force,
      triggeredBy: params.triggeredBy,
      reason: params.reason,
    };
    return this.backgroundJobs.enqueue({
      jobType: 'recommendations_rebuild',
      payload,
      dedupeKey,
      priority: 100,
      maxAttempts: 5,
    });
  }

  async completeBackgroundJob(
    jobId: number,
    resultPayload: Record<string, unknown>
  ): Promise<void> {
    await this.backgroundJobs.complete(jobId, resultPayload);
  }

  async failBackgroundJob(jobId: number, errorMessage: string): Promise<void> {
    await this.backgroundJobs.fail(jobId, errorMessage);
  }

  async getLatestRun(
    target: RecommendationTarget,
    queryable: Queryable = this.pool
  ): Promise<RecommendationRunSummary | null> {
    const result = await queryable.query<RunRow>(
      `
      SELECT id, target, status, settings_hash, input_hash, started_at, finished_at, error
      FROM recommendation_runs
      WHERE target = $1
      ORDER BY started_at DESC
      LIMIT 1
      `,
      [target]
    );

    if (result.rowCount === 0) {
      return null;
    }

    return mapRunSummary(result.rows[0]);
  }

  async getLatestSuccessfulRun(
    target: RecommendationTarget,
    queryable: Queryable = this.pool
  ): Promise<RecommendationRunSummary | null> {
    const result = await queryable.query<RunRow>(
      `
      SELECT id, target, status, settings_hash, input_hash, started_at, finished_at, error
      FROM recommendation_runs
      WHERE target = $1 AND status = 'SUCCESS'
      ORDER BY started_at DESC
      LIMIT 1
      `,
      [target]
    );

    if (result.rowCount === 0) {
      return null;
    }

    return mapRunSummary(result.rows[0]);
  }

  async createRun(params: {
    client: Queryable;
    target: RecommendationTarget;
    settingsHash: string;
    inputHash: string;
    triggeredBy: 'manual' | 'scheduler' | 'stale-read';
  }): Promise<number> {
    const result = await params.client.query<{ id: number }>(
      `
      INSERT INTO recommendation_runs (target, status, triggered_by, settings_hash, input_hash, started_at)
      VALUES ($1, 'RUNNING', $2, $3, $4, NOW())
      RETURNING id
      `,
      [params.target, params.triggeredBy, params.settingsHash, params.inputHash]
    );

    return result.rows[0].id;
  }

  async finalizeRunSuccess(params: {
    client: Queryable;
    runId: number;
    target: RecommendationTarget;
    recommendationsByMode: Record<RecommendationRuntimeMode, RankedRecommendationItem[]>;
    lanesByMode: Record<RecommendationRuntimeMode, RecommendationLaneCollection>;
    historyUpdates: Array<{
      target: RecommendationTarget;
      runtimeMode: RecommendationRuntimeMode;
      igdbGameId: string;
      platformIgdbId: number;
    }>;
    similarityEdges: SimilarityEdge[];
    /** Defaults to daily rebuilds. */
    repeatHistory?: RepeatHistoryTiming;
  }): Promise<void> {
    const repeatHistory =
      params.repeatHistory ?? repeatHistoryTiming(DEFAULT_REBUILD_INTERVAL_HOURS);
    await params.client.query('BEGIN');

    try {
      for (const [runtimeMode, items] of Object.entries(params.recommendationsByMode) as Array<
        [RecommendationRuntimeMode, RankedRecommendationItem[]]
      >) {
        for (const batch of chunkItems(items, 500)) {
          const insertBatch = buildRecommendationsInsertBatch({
            runId: params.runId,
            runtimeMode,
            items: batch,
          });

          await params.client.query(
            `INSERT INTO recommendations (run_id, runtime_mode, rank, igdb_game_id, platform_igdb_id, score_total, score_components, explanations) VALUES ${insertBatch.sqlValues}`,
            insertBatch.values
          );
        }
      }

      for (const runtimeMode of Object.keys(params.lanesByMode) as RecommendationRuntimeMode[]) {
        const lanes = params.lanesByMode[runtimeMode];
        for (const lane of [
          'overall',
          'hiddenGems',
          'exploration',
          'blended',
          'popular',
          'recent',
        ] as RecommendationLaneKey[]) {
          const items = lanes[lane];

          let rankOffset = 0;
          for (const batch of chunkItems(items, 500)) {
            const insertBatch = buildRecommendationLanesInsertBatch({
              runId: params.runId,
              runtimeMode,
              lane,
              items: batch,
              rankOffset,
            });
            rankOffset += batch.length;

            await params.client.query(
              `INSERT INTO recommendation_lanes (run_id, runtime_mode, lane, rank, igdb_game_id, platform_igdb_id, score_total, score_components, explanations) VALUES ${insertBatch.sqlValues}`,
              insertBatch.values
            );
          }
        }
      }

      const similarityEdges = params.similarityEdges;
      for (const batch of chunkItems(similarityEdges, 500)) {
        const insertBatch = buildSimilarityInsertBatch({
          runId: params.runId,
          target: params.target,
          runtimeMode: 'NEUTRAL',
          edges: batch,
        });

        await params.client.query(
          `INSERT INTO game_similarity (run_id, target, runtime_mode, source_igdb_game_id, source_platform_igdb_id, similar_igdb_game_id, similar_platform_igdb_id, similarity, reasons, updated_at) VALUES ${insertBatch.sqlValues}`,
          insertBatch.values
        );
      }

      for (const batch of chunkItems(params.historyUpdates, 500)) {
        const upsertBatch = buildHistoryUpsertBatch(batch);
        const next = upsertBatch.values.length;

        await params.client.query(
          buildHistoryUpsertSql(upsertBatch.sqlValues, {
            minIncrementSeconds: `$${String(next + 1)}`,
            halfLifeSeconds: `$${String(next + 2)}`,
          }),
          [
            ...upsertBatch.values,
            repeatHistory.minIncrementHours * 3600,
            repeatHistory.halfLifeHours * 3600,
          ]
        );
      }

      await params.client.query(
        "UPDATE recommendation_runs SET status = 'SUCCESS', finished_at = NOW(), error = NULL WHERE id = $1",
        [params.runId]
      );

      await params.client.query('COMMIT');
    } catch (error) {
      await params.client.query('ROLLBACK');
      throw error;
    }
  }

  async markRunFailed(params: {
    client: Queryable;
    runId: number;
    errorMessage: string;
  }): Promise<void> {
    await params.client.query(
      "UPDATE recommendation_runs SET status = 'FAILED', finished_at = NOW(), error = $2 WHERE id = $1",
      [params.runId, params.errorMessage]
    );
  }

  /* prettier-ignore */ async failStaleRunningRuns(params?: { maxAgeMinutes?: number; errorMessage?: string; target?: RecommendationTarget | null }): Promise<{ failedCount: number; runIds: number[] }> {
    const maxAgeMinutes = Number.isInteger(params?.maxAgeMinutes)
      ? Math.max(1, params?.maxAgeMinutes ?? 0)
      : 30;
    let errorMessage = 'orphaned RUNNING run recovered after worker loss';
    if (typeof params?.errorMessage === 'string' && params.errorMessage.trim().length > 0) {
      errorMessage = params.errorMessage.trim();
    }
    const target = params?.target ?? null;
    const result = await this.pool.query<{ id: number }>(`UPDATE recommendation_runs SET status = 'FAILED', finished_at = NOW(), error = COALESCE(error, $3) WHERE status = 'RUNNING' AND started_at < (NOW() - make_interval(mins => $1)) AND ($2::text IS NULL OR target = $2) AND NOT EXISTS (SELECT 1 FROM background_jobs WHERE background_jobs.job_type = 'recommendations_rebuild' AND background_jobs.status = 'running' AND COALESCE(background_jobs.payload->>'target', '') = recommendation_runs.target) RETURNING id`, [maxAgeMinutes, target, errorMessage]);
    return { failedCount: result.rowCount ?? 0, runIds: result.rows.map((row) => row.id) }; }
  async readTopRecommendations(params: {
    target: RecommendationTarget;
    runtimeMode: RecommendationRuntimeMode;
    limit: number;
  }): Promise<{ run: RecommendationRunSummary; items: RankedRecommendationItem[] } | null> {
    const run = await this.getLatestSuccessfulRun(params.target);

    if (!run) {
      return null;
    }

    const statusFilter = buildStatusFilterForTarget(params.target);
    const itemResult = await this.pool.query<RecommendationRow>(
      `
      SELECT recommendations.rank, recommendations.igdb_game_id, recommendations.platform_igdb_id,
             recommendations.score_total, recommendations.score_components, recommendations.explanations
      FROM recommendations
      INNER JOIN games
        ON games.igdb_game_id = recommendations.igdb_game_id
       AND games.platform_igdb_id = recommendations.platform_igdb_id
      WHERE recommendations.run_id = $1
        AND recommendations.runtime_mode = $2
        AND COALESCE(games.payload->>'listType', '') = $3
        AND COALESCE(games.payload->>'status', '') = ANY($4::text[])
      ORDER BY recommendations.rank ASC
      LIMIT $5
      `,
      [
        run.id,
        params.runtimeMode,
        statusFilter.listType,
        statusFilter.allowedStatuses,
        params.limit,
      ]
    );

    return {
      run,
      items: itemResult.rows.map(mapRecommendationRow),
    };
  }

  async readRecommendationLanes(params: {
    target: RecommendationTarget;
    lane: RecommendationLaneKey;
    runtimeMode: RecommendationRuntimeMode;
    offset: number;
    limit: number;
  }): Promise<{
    run: RecommendationRunSummary;
    lane: RecommendationLaneKey;
    items: RankedRecommendationItem[];
    page: RecommendationPageInfo;
  } | null> {
    const run = await this.getLatestSuccessfulRun(params.target);

    if (!run) {
      return null;
    }

    const result = await this.readRecommendationLanesForRun({
      run,
      target: params.target,
      lane: params.lane,
      runtimeMode: params.runtimeMode,
      offset: params.offset,
      limit: params.limit,
    });

    return result;
  }

  async readRecommendationLaneCollection(params: {
    target: RecommendationTarget;
    runtimeMode: RecommendationRuntimeMode;
    limit: number;
  }): Promise<{
    run: RecommendationRunSummary;
    lanes: RecommendationLaneCollection;
  } | null> {
    const run = await this.getLatestSuccessfulRun(params.target);

    if (!run) {
      return null;
    }

    const statusFilter = buildStatusFilterForTarget(params.target);
    const rows = await this.pool.query<LaneRow>(
      `
      SELECT recommendation_lanes.lane, recommendation_lanes.rank, recommendation_lanes.igdb_game_id,
             recommendation_lanes.platform_igdb_id, recommendation_lanes.score_total,
             recommendation_lanes.score_components, recommendation_lanes.explanations
      FROM recommendation_lanes
      INNER JOIN games
        ON games.igdb_game_id = recommendation_lanes.igdb_game_id
       AND games.platform_igdb_id = recommendation_lanes.platform_igdb_id
      WHERE recommendation_lanes.run_id = $1
        AND recommendation_lanes.runtime_mode = $2
        AND COALESCE(games.payload->>'listType', '') = $3
        AND COALESCE(games.payload->>'status', '') = ANY($4::text[])
      ORDER BY recommendation_lanes.lane ASC, recommendation_lanes.rank ASC
      `,
      [run.id, params.runtimeMode, statusFilter.listType, statusFilter.allowedStatuses]
    );

    const lanes: RecommendationLaneCollection = {
      overall: [],
      hiddenGems: [],
      exploration: [],
      blended: [],
      popular: [],
      recent: [],
    };

    for (const row of rows.rows) {
      const lane = row.lane;
      if (lanes[lane].length >= params.limit) {
        continue;
      }

      lanes[lane].push(mapRecommendationRow(row));
    }

    return {
      run,
      lanes,
    };
  }

  private async readRecommendationLanesForRun(params: {
    run: RecommendationRunSummary;
    target: RecommendationTarget;
    lane: RecommendationLaneKey;
    runtimeMode: RecommendationRuntimeMode;
    offset: number;
    limit: number;
  }): Promise<{
    run: RecommendationRunSummary;
    lane: RecommendationLaneKey;
    items: RankedRecommendationItem[];
    page: RecommendationPageInfo;
  }> {
    const statusFilter = buildStatusFilterForTarget(params.target);
    const rows = await this.pool.query<LaneRow>(
      `
      SELECT recommendation_lanes.lane, recommendation_lanes.rank, recommendation_lanes.igdb_game_id,
             recommendation_lanes.platform_igdb_id, recommendation_lanes.score_total,
             recommendation_lanes.score_components, recommendation_lanes.explanations
      FROM recommendation_lanes
      INNER JOIN games
        ON games.igdb_game_id = recommendation_lanes.igdb_game_id
       AND games.platform_igdb_id = recommendation_lanes.platform_igdb_id
      WHERE recommendation_lanes.run_id = $1
        AND recommendation_lanes.runtime_mode = $2
        AND recommendation_lanes.lane = $3
        AND COALESCE(games.payload->>'listType', '') = $4
        AND COALESCE(games.payload->>'status', '') = ANY($5::text[])
      ORDER BY recommendation_lanes.rank ASC
      LIMIT $6
      OFFSET $7
      `,
      [
        params.run.id,
        params.runtimeMode,
        params.lane,
        statusFilter.listType,
        statusFilter.allowedStatuses,
        params.limit + 1,
        params.offset,
      ]
    );
    const items = rows.rows.slice(0, params.limit).map(mapRecommendationRow);
    const nextOffset = params.offset + params.limit;
    const hasMore = rows.rows.length > params.limit && nextOffset <= MAX_RECOMMENDATION_PAGE_OFFSET;

    return {
      run: params.run,
      lane: params.lane,
      items,
      page: {
        offset: params.offset,
        limit: params.limit,
        hasMore,
        nextOffset: hasMore ? nextOffset : null,
      },
    };
  }

  async readSimilarGames(params: {
    igdbGameId: string;
    platformIgdbId: number;
    target: RecommendationTarget;
    runtimeMode: RecommendationRuntimeMode;
    limit: number;
  }): Promise<
    Array<{
      igdbGameId: string;
      platformIgdbId: number;
      similarity: number;
      reasons: SimilarityEdge['reasons'];
    }>
  > {
    const run = await this.getLatestSuccessfulRun(params.target);
    if (!run) {
      return [];
    }

    const statusFilter = buildStatusFilterForTarget(params.target);
    const result = await this.pool.query<SimilarityRow>(
      `
      WITH ranked AS (
        SELECT
          game_similarity.similar_igdb_game_id,
          game_similarity.similar_platform_igdb_id,
          game_similarity.similarity,
          game_similarity.reasons,
          CASE WHEN game_similarity.runtime_mode = $3 THEN 0 ELSE 1 END AS mode_priority,
          ROW_NUMBER() OVER (
            PARTITION BY game_similarity.similar_igdb_game_id, game_similarity.similar_platform_igdb_id
            ORDER BY
              CASE WHEN game_similarity.runtime_mode = $3 THEN 0 ELSE 1 END ASC,
              game_similarity.similarity DESC,
              game_similarity.similar_igdb_game_id ASC,
              game_similarity.similar_platform_igdb_id ASC
          ) AS mode_rank
        FROM game_similarity
        INNER JOIN games
          ON games.igdb_game_id = game_similarity.similar_igdb_game_id
         AND games.platform_igdb_id = game_similarity.similar_platform_igdb_id
        WHERE game_similarity.run_id = $1
          AND game_similarity.target = $2
          AND game_similarity.runtime_mode = ANY(ARRAY[$3::text, $4::text])
          AND game_similarity.source_igdb_game_id = $5
          AND game_similarity.source_platform_igdb_id = $6
          AND game_similarity.similar_igdb_game_id <> $5
          AND COALESCE(games.payload->>'listType', '') = $7
          AND COALESCE(games.payload->>'status', '') = ANY($8::text[])
      )
      SELECT similar_igdb_game_id, similar_platform_igdb_id, similarity, reasons
      FROM ranked
      WHERE mode_rank = 1
      ORDER BY similarity DESC, mode_priority ASC, similar_igdb_game_id ASC, similar_platform_igdb_id ASC
      LIMIT $9
      `,
      [
        run.id,
        params.target,
        params.runtimeMode,
        'NEUTRAL',
        params.igdbGameId,
        params.platformIgdbId,
        statusFilter.listType,
        statusFilter.allowedStatuses,
        params.limit,
      ]
    );

    return result.rows.map((row) => ({
      igdbGameId: row.similar_igdb_game_id,
      platformIgdbId: row.similar_platform_igdb_id,
      similarity:
        typeof row.similarity === 'string' ? Number.parseFloat(row.similarity) : row.similarity,
      reasons: row.reasons,
    }));
  }

  async listRecommendationHistory(params: {
    target: RecommendationTarget;
    runtimeMode: RecommendationRuntimeMode;
    queryable?: Queryable;
  }): Promise<Map<string, RecommendationHistoryEntry>> {
    const queryable = params.queryable ?? this.pool;
    const result = await queryable.query<HistoryRow>(
      `
      SELECT igdb_game_id, platform_igdb_id, recommendation_count, last_recommended_at
      FROM recommendation_history
      WHERE target = $1 AND runtime_mode = $2
      `,
      [params.target, params.runtimeMode]
    );

    const map = new Map<string, RecommendationHistoryEntry>();

    for (const row of result.rows) {
      map.set(buildGameKey(row.igdb_game_id, row.platform_igdb_id), {
        recommendationCount: row.recommendation_count,
        lastRecommendedAt: row.last_recommended_at,
      });
    }

    return map;
  }

  async listGameEmbeddings(queryable: Queryable = this.pool): Promise<StoredGameEmbedding[]> {
    const result = await queryable.query<EmbeddingRow>(
      `
      SELECT
        igdb_game_id,
        platform_igdb_id,
        embedding,
        embedding_model,
        source_hash,
        created_at,
        updated_at
      FROM game_embeddings
      `
    );

    return result.rows
      .map((row) => ({
        igdbGameId: row.igdb_game_id,
        platformIgdbId: row.platform_igdb_id,
        embedding: parseEmbeddingVector(row.embedding),
        embeddingModel: row.embedding_model,
        sourceHash: row.source_hash,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }))
      .filter((row) => row.embedding.length > 0);
  }

  async upsertGameEmbeddings(params: {
    client: Queryable;
    rows: GameEmbeddingUpsertInput[];
  }): Promise<void> {
    if (params.rows.length === 0) {
      return;
    }

    for (const row of params.rows) {
      await params.client.query(
        `
        INSERT INTO game_embeddings
          (
            igdb_game_id,
            platform_igdb_id,
            embedding,
            embedding_model,
            source_hash,
            created_at,
            updated_at
          )
        VALUES ($1, $2, $3::vector, $4, $5, NOW(), NOW())
        ON CONFLICT (igdb_game_id, platform_igdb_id)
        DO UPDATE
          SET embedding = EXCLUDED.embedding,
              embedding_model = EXCLUDED.embedding_model,
              source_hash = EXCLUDED.source_hash,
              updated_at = NOW()
        `,
        [
          row.igdbGameId,
          row.platformIgdbId,
          serializeEmbeddingVector(row.embedding),
          row.embeddingModel,
          row.sourceHash,
        ]
      );
    }
  }

  async listEmbeddingMap(
    queryable: Queryable = this.pool
  ): Promise<Map<string, StoredGameEmbedding>> {
    const rows = await this.listGameEmbeddings(queryable);
    const map = new Map<string, StoredGameEmbedding>();

    for (const row of rows) {
      map.set(buildGameKey(row.igdbGameId, row.platformIgdbId), row);
    }

    return map;
  }
}

function buildStatusFilterForTarget(target: RecommendationTarget): {
  listType: 'collection' | 'wishlist' | 'discovery';
  allowedStatuses: Array<GameStatus | ''>;
} {
  if (target === 'BACKLOG') {
    return {
      listType: 'collection',
      allowedStatuses: ['', 'wantToPlay'],
    };
  }

  if (target === 'DISCOVERY') {
    return {
      listType: 'discovery',
      allowedStatuses: [...DISCOVERY_RECOMMENDATION_ALLOWED_STATUSES],
    };
  }

  return {
    listType: 'wishlist',
    allowedStatuses: ['', 'wantToPlay', 'playing', 'paused', 'replay'],
  };
}

function mapRunSummary(row: RunRow): RecommendationRunSummary {
  return {
    id: row.id,
    target: row.target,
    status: row.status,
    settingsHash: row.settings_hash,
    inputHash: row.input_hash,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    error: row.error,
  };
}

function mapRecommendationRow(row: RecommendationRow | LaneRow): RankedRecommendationItem {
  return {
    rank: row.rank,
    igdbGameId: row.igdb_game_id,
    platformIgdbId: row.platform_igdb_id,
    scoreTotal:
      typeof row.score_total === 'string' ? Number.parseFloat(row.score_total) : row.score_total,
    scoreComponents: row.score_components,
    explanations: row.explanations,
  };
}

export function parseEmbeddingVector(value: string | number[]): number[] {
  if (Array.isArray(value)) {
    return value.filter((entry) => Number.isFinite(entry));
  }

  if (typeof value !== 'string') {
    return [];
  }

  const normalized = value.trim().replace(/^\[/, '').replace(/\]$/, '');

  if (!normalized) {
    return [];
  }

  return normalized
    .split(',')
    .map((entry) => Number.parseFloat(entry.trim()))
    .filter((entry) => Number.isFinite(entry));
}

function serializeEmbeddingVector(embedding: number[]): string {
  return `[${embedding.map((value) => round6(value)).join(',')}]`;
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

/**
 * The retry entries discovery enrichment owns. Price sources keep theirs in the same object
 * (playstationStore, nintendoEshop, and the legacy psprices) and write them themselves.
 */
const DISCOVERY_ENRICHMENT_RETRY_KEYS = ['hltb', 'metacritic', 'steam'] as const;

export interface DiscoveryEnrichmentPatch {
  /** Top-level fields enrichment changed, with their new values. */
  fields: Record<string, unknown>;
  /** The values those fields had when enrichment read the row (null when absent). */
  expectedFields: Record<string, unknown>;
  /** Enrichment's retry entries that changed; each is replaced, or removed when not in `retryEntries`. */
  retryKeys: string[];
  /** The new values of the changed retry entries that still exist. */
  retryEntries: Record<string, unknown>;
  /** The values the changed retry entries had when enrichment read the row (null when absent). */
  expectedRetryEntries: Record<string, unknown>;
}

/**
 * What discovery enrichment changed between the row it read and its result, compared by value
 * (Postgres returns jsonb objects with their keys in its own order, so text comparison would see
 * every rebuilt object as changed). Null when nothing changed.
 *
 * Enrichment only ever sets fields, so a field missing from `next` isn't treated as removed; its
 * one removal, of the whole enrichmentRetry object, is expressed as removing its own entries.
 */
export function buildDiscoveryEnrichmentPatch(
  previous: Record<string, unknown>,
  next: Record<string, unknown>
): DiscoveryEnrichmentPatch | null {
  const fields: Record<string, unknown> = {};
  const expectedFields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(next)) {
    if (
      key !== 'enrichmentRetry' &&
      value !== undefined &&
      !isSameJsonValue(value, previous[key])
    ) {
      fields[key] = value;
      expectedFields[key] = previous[key] ?? null;
    }
  }

  const previousRetry = asRetryObject(previous['enrichmentRetry']);
  const nextRetry = asRetryObject(next['enrichmentRetry']);
  const retryKeys: string[] = [];
  const retryEntries: Record<string, unknown> = {};
  const expectedRetryEntries: Record<string, unknown> = {};
  for (const key of DISCOVERY_ENRICHMENT_RETRY_KEYS) {
    if (isSameJsonValue(previousRetry[key], nextRetry[key])) {
      continue;
    }
    retryKeys.push(key);
    expectedRetryEntries[key] = previousRetry[key] ?? null;
    if (nextRetry[key] !== undefined && nextRetry[key] !== null) {
      retryEntries[key] = nextRetry[key];
    }
  }

  return Object.keys(fields).length > 0 || retryKeys.length > 0
    ? { fields, expectedFields, retryKeys, retryEntries, expectedRetryEntries }
    : null;
}

/** JSON equality that ignores object key order; absent and null count as the same. */
function isSameJsonValue(left: unknown, right: unknown): boolean {
  return canonicalJson(left ?? null) === canonicalJson(right ?? null);
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry ?? null)).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`);
    return `{${entries.join(',')}}`;
  }
  return value === undefined ? 'null' : JSON.stringify(value);
}

function asRetryObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
