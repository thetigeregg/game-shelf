import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  NO_GROUPING_CHOICES,
  parseGroupingChoices,
  PRIMARY_PLATFORMS_SETTING_KEY,
  selectCandidates,
  UNGROUPED_GAMES_SETTING_KEY,
  type GroupingChoices,
} from './candidates.js';
import { buildEmbeddingText } from './embedding-text.js';
import { EmbeddingClient, OpenAiEmbeddingClient } from './embedding-client.js';
import { buildExplanation } from './explanations.js';
import {
  buildDisplayedHistoryUpdates,
  decayRecommendationCount,
  repeatHistoryTiming,
} from './history.js';
import { buildRecommendationLanes } from './lanes.js';
import { buildKeywordArtifacts } from './keyword-stats.js';
import { normalizeTokenKey } from './normalize.js';
import { EmbeddingRepository } from './embedding-repository.js';
import { DiscoveryCandidateRecord, DiscoveryIgdbClient } from './discovery-igdb-client.js';
import { buildDiscoveryRecommendationLanes } from './discovery-lanes.js';
import { buildSimilarDiscoverySeeds } from './discovery-similar.js';
import { RecommendationRepository } from './repository.js';
import { parseRecommendationRuntimeMode, RECOMMENDATION_RUNTIME_MODES } from './runtime.js';
import {
  prepareScoringContext,
  rankCandidates,
  RecommendationScoringContext,
  scoreCandidatesBase,
} from './pipeline.js';
import { buildGameKey } from './semantic.js';
import { buildTasteSignalModel } from './signal.js';
import { buildSimilarityGraph } from './similarity.js';
import {
  DiscoverySource,
  discoverySourcesOf,
  GameEmbeddingUpsertInput,
  NormalizedGameRecord,
  RankedRecommendationItem,
  RebuildResult,
  RecommendationLaneCollection,
  RecommendationLaneKey,
  RecommendationPageInfo,
  RecommendationRebuildQueueReason,
  RecommendationRunSummary,
  RecommendationRuntimeMode,
  RecommendationTarget,
  SimilarityReasons,
  StoredGameEmbedding,
} from './types.js';

const RANKING_DEDUPE_BUFFER = 25;
const MAX_RECOMMENDATION_PAGE_LIMIT = 50;
const MAX_RECOMMENDATION_PAGE_OFFSET = 1000;

export interface RecommendationServiceOptions {
  topLimit: number;
  laneLimit: number;
  similarityK: number;
  staleHours: number;
  failureBackoffMinutes: number;
  semanticWeight: number;
  similarityStructuredWeight: number;
  similaritySemanticWeight: number;
  embeddingModel: string;
  embeddingDimensions: number;
  embeddingBatchSize: number;
  runtimeModeDefault: RecommendationRuntimeMode;
  explorationWeight: number;
  diversityPenaltyWeight: number;
  repeatPenaltyStep: number;
  tuningMinRated: number;
  keywordsStructuredMax: number;
  keywordsEmbeddingMax: number;
  keywordsGlobalMaxRatio: number;
  keywordsStructuredMaxRatio: number;
  keywordsMinLibraryCount: number;
  keywordsWeight: number;
  themesWeight: number;
  ratingMeanCenterWeight: number;
  statusSignalWeight: number;
  igdbSimilarWeight: number;
  similarityThemeWeight: number;
  similarityGenreWeight: number;
  similaritySeriesWeight: number;
  similarityDeveloperWeight: number;
  similarityPublisherWeight: number;
  similarityKeywordWeight: number;
  discoveryEnabled: boolean;
  discoveryPoolSize: number;
  discoveryRefreshHours: number;
  discoveryPopularRefreshHours: number;
  discoveryRecentRefreshHours: number;
  discoveryIgdbRequestTimeoutMs: number;
  discoveryIgdbMaxRequestsPerSecond: number;
}

export interface RecommendationServiceDependencies {
  embeddingRepository?: EmbeddingRepository;
  embeddingClient?: EmbeddingClient;
  nowProvider?: () => number;
  discoveryClient?: DiscoveryIgdbClient;
}

export type RebuildAttemptResult =
  | RebuildResult
  | { target: RecommendationTarget; status: 'LOCKED' }
  | { target: RecommendationTarget; status: 'BACKOFF_SKIPPED' };

export interface RecommendationServiceApi {
  rebuild(params: {
    target: RecommendationTarget;
    force?: boolean;
    triggeredBy?: 'manual' | 'scheduler' | 'stale-read';
  }): Promise<RebuildAttemptResult>;
  rebuildIfStale(
    target: RecommendationTarget,
    triggeredBy: 'scheduler' | 'stale-read'
  ): Promise<RebuildAttemptResult | null>;
  ensureRebuildQueuedIfStale(
    target: RecommendationTarget,
    triggeredBy: 'scheduler' | 'stale-read'
  ): Promise<{
    queued: boolean;
    reason: RecommendationRebuildQueueReason | 'fresh';
    jobId: number | null;
  }>;
  enqueueRebuild(params: {
    target: RecommendationTarget;
    force: boolean;
    triggeredBy: 'manual' | 'scheduler' | 'stale-read';
  }): Promise<{ jobId: number; deduped: boolean }>;
  resolveRuntimeMode(
    runtimeMode?: RecommendationRuntimeMode | null
  ): Promise<RecommendationRuntimeMode>;
  getTopRecommendations(
    target: RecommendationTarget,
    limit: number,
    runtimeMode?: RecommendationRuntimeMode | null
  ): Promise<{
    run: RecommendationRunSummary;
    runtimeMode: RecommendationRuntimeMode;
    items: RankedRecommendationItem[];
  } | null>;
  getRecommendationLanes(
    target: RecommendationTarget,
    lane: RecommendationLaneKey,
    offset: number,
    limit: number,
    runtimeMode?: RecommendationRuntimeMode | null
  ): Promise<{
    run: RecommendationRunSummary;
    runtimeMode: RecommendationRuntimeMode;
    lane: RecommendationLaneKey;
    items: RankedRecommendationItem[];
    page: RecommendationPageInfo;
  } | null>;
  getRecommendationLaneCollection(
    target: RecommendationTarget,
    limit: number,
    runtimeMode?: RecommendationRuntimeMode | null
  ): Promise<{
    run: RecommendationRunSummary;
    runtimeMode: RecommendationRuntimeMode;
    lanes: RecommendationLaneCollection;
  } | null>;
  getSimilarGames(params: {
    igdbGameId: string;
    platformIgdbId: number;
    target: RecommendationTarget;
    runtimeMode?: RecommendationRuntimeMode | null;
    offset: number;
    limit: number;
  }): Promise<{
    runtimeMode: RecommendationRuntimeMode;
    items: Array<{
      igdbGameId: string;
      platformIgdbId: number;
      similarity: number;
      reasons: SimilarityReasons;
    }>;
    page: RecommendationPageInfo;
  }>;
}

export class RecommendationService implements RecommendationServiceApi {
  private readonly embeddingRepository: EmbeddingRepository;
  private readonly embeddingClient: EmbeddingClient;
  private readonly discoveryClient: DiscoveryIgdbClient;
  private readonly nowProvider: () => number;

  constructor(
    private readonly repository: RecommendationRepository,
    private readonly options: RecommendationServiceOptions,
    dependencies: RecommendationServiceDependencies = {}
  ) {
    this.embeddingRepository =
      dependencies.embeddingRepository ?? new EmbeddingRepository(repository);
    this.embeddingClient =
      dependencies.embeddingClient ??
      new OpenAiEmbeddingClient({
        apiKey: '',
        model: this.options.embeddingModel,
        dimensions: this.options.embeddingDimensions,
      });
    this.nowProvider = dependencies.nowProvider ?? (() => Date.now());
    this.discoveryClient =
      dependencies.discoveryClient ??
      new DiscoveryIgdbClient({
        twitchClientId: '',
        twitchClientSecret: '',
        requestTimeoutMs: this.options.discoveryIgdbRequestTimeoutMs,
        maxRequestsPerSecond: this.options.discoveryIgdbMaxRequestsPerSecond,
      });
  }

  async rebuild(params: {
    target: RecommendationTarget;
    force?: boolean;
    triggeredBy?: 'manual' | 'scheduler' | 'stale-read';
  }): Promise<RebuildAttemptResult> {
    const force = params.force === true;
    const triggeredBy = params.triggeredBy ?? 'manual';

    const locked = await this.repository.withTargetLock(params.target, async (client) => {
      const latestRun = await this.repository.getLatestRun(params.target, client);

      if (!force && triggeredBy !== 'manual' && this.isFailureBackoffActive(latestRun)) {
        return {
          target: params.target,
          status: 'BACKOFF_SKIPPED' as const,
        };
      }

      let games = await this.repository.listNormalizedGames(client);
      if (params.target === 'DISCOVERY' && this.options.discoveryEnabled) {
        await this.refreshDiscoveryPool({
          client,
          force,
          games,
        });
        games = await this.repository.listNormalizedGames(client);
      }
      // Only BACKLOG depends on grouping, so other targets don't read it or rebuild for it.
      const groupingChoices =
        params.target === 'BACKLOG'
          ? parseGroupingChoices(
              await this.repository.getSetting(UNGROUPED_GAMES_SETTING_KEY, client),
              await this.repository.getSetting(PRIMARY_PLATFORMS_SETTING_KEY, client)
            )
          : NO_GROUPING_CHOICES;
      const keywordArtifacts = this.buildKeywordArtifacts(games);
      const settingsHash = this.computeSettingsHash();
      const inputHash = this.computeInputHash(
        games,
        params.target,
        keywordArtifacts,
        groupingChoices
      );
      const latestSuccess = await this.repository.getLatestSuccessfulRun(params.target, client);

      if (
        latestSuccess &&
        !force &&
        latestSuccess.settingsHash === settingsHash &&
        latestSuccess.inputHash === inputHash
      ) {
        return {
          target: params.target,
          runId: latestSuccess.id,
          status: 'SKIPPED' as const,
          reusedRunId: latestSuccess.id,
        };
      }

      const histories = await this.loadHistoryByMode(params.target, client);

      const runId = await this.repository.createRun({
        client,
        target: params.target,
        settingsHash,
        inputHash,
        triggeredBy,
      });

      try {
        const embeddingsByGame = await this.ensureEmbeddings({
          client,
          games,
          embeddingKeywordsByGame: keywordArtifacts.embeddingKeywordsByGame,
        });
        const scoringContext = prepareScoringContext({
          games,
          embeddingsByGame,
          structuredKeywordsByGame: keywordArtifacts.structuredKeywordsByGame,
          options: this.options,
        });
        const recommendationsByMode = this.buildRecommendationsByMode({
          games,
          target: params.target,
          groupingChoices,
          scoringContext,
          histories,
        });
        const lanesByMode = this.buildLanesByMode({
          target: params.target,
          games,
          recommendationsByMode,
          scoringContext,
          histories,
        });
        const historyUpdates = buildDisplayedHistoryUpdates(params.target, lanesByMode);
        const similarityTargets = selectCandidates(games, params.target, groupingChoices);
        const similarityEdges = buildSimilarityGraph({
          games,
          sourceGames: games,
          targetGames: similarityTargets,
          topK: this.options.similarityK,
          embeddingsByGame,
          structuredWeight: this.options.similarityStructuredWeight,
          semanticWeight: this.options.similaritySemanticWeight,
          structuredKeywordsByGame: keywordArtifacts.structuredKeywordsByGame,
          cosineCalibration: scoringContext.cosineCalibration,
          structuredFamilyWeight: {
            themes: this.options.similarityThemeWeight,
            genres: this.options.similarityGenreWeight,
            series: this.options.similaritySeriesWeight,
            developers: this.options.similarityDeveloperWeight,
            publishers: this.options.similarityPublisherWeight,
            keywords: this.options.similarityKeywordWeight,
          },
        });
        await this.repository.finalizeRunSuccess({
          client,
          runId,
          target: params.target,
          recommendationsByMode,
          lanesByMode,
          historyUpdates,
          similarityEdges,
          repeatHistory: repeatHistoryTiming(this.options.staleHours),
        });

        return {
          target: params.target,
          runId,
          status: 'SUCCESS' as const,
        };
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : 'Unknown recommendation error.';
        await this.repository.markRunFailed({
          client,
          runId,
          errorMessage,
        });

        return {
          target: params.target,
          runId,
          status: 'FAILED' as const,
        };
      }
    });

    if (!locked.acquired) {
      return {
        target: params.target,
        status: 'LOCKED',
      };
    }

    return locked.value;
  }

  async rebuildIfStale(
    target: RecommendationTarget,
    triggeredBy: 'scheduler' | 'stale-read'
  ): Promise<RebuildAttemptResult | null> {
    const latest = await this.repository.getLatestSuccessfulRun(target);

    if (latest && !this.isStale(latest)) {
      return null;
    }

    return this.rebuild({
      target,
      force: false,
      triggeredBy,
    });
  }

  async ensureRebuildQueuedIfStale(
    target: RecommendationTarget,
    triggeredBy: 'scheduler' | 'stale-read'
  ): Promise<{
    queued: boolean;
    reason: RecommendationRebuildQueueReason | 'fresh';
    jobId: number | null;
  }> {
    const latest = await this.repository.getLatestSuccessfulRun(target);

    if (latest && !this.isStale(latest)) {
      return { queued: false, reason: 'fresh', jobId: null };
    }

    const reason: RecommendationRebuildQueueReason = latest ? 'stale' : 'missing';
    const queued = await this.repository.enqueueRecommendationRebuildJob({
      target,
      force: false,
      triggeredBy,
      reason,
    });
    return {
      queued: true,
      reason,
      jobId: queued.jobId,
    };
  }

  async enqueueRebuild(params: {
    target: RecommendationTarget;
    force: boolean;
    triggeredBy: 'manual' | 'scheduler' | 'stale-read';
  }): Promise<{ jobId: number; deduped: boolean }> {
    return this.repository.enqueueRecommendationRebuildJob({
      target: params.target,
      force: params.force,
      triggeredBy: params.triggeredBy,
      reason: params.force ? 'forced' : 'stale',
    });
  }

  async resolveRuntimeMode(
    runtimeMode?: RecommendationRuntimeMode | null
  ): Promise<RecommendationRuntimeMode> {
    if (runtimeMode) {
      return runtimeMode;
    }

    const fromSettings = await this.repository.getRuntimeModeDefault();
    if (fromSettings) {
      return fromSettings;
    }

    return this.options.runtimeModeDefault;
  }

  async getTopRecommendations(
    target: RecommendationTarget,
    limit: number,
    runtimeMode?: RecommendationRuntimeMode | null
  ): Promise<{
    run: RecommendationRunSummary;
    runtimeMode: RecommendationRuntimeMode;
    items: RankedRecommendationItem[];
  } | null> {
    const resolvedRuntimeMode = await this.resolveRuntimeMode(runtimeMode);
    const safeLimit = normalizeLimit(limit, this.options.topLimit);
    const result = await this.repository.readTopRecommendations({
      target,
      runtimeMode: resolvedRuntimeMode,
      limit: safeLimit,
    });

    if (!result) {
      return null;
    }

    return {
      ...result,
      runtimeMode: resolvedRuntimeMode,
    };
  }

  async getRecommendationLanes(
    target: RecommendationTarget,
    lane: RecommendationLaneKey,
    offset: number,
    limit: number,
    runtimeMode?: RecommendationRuntimeMode | null
  ): Promise<{
    run: RecommendationRunSummary;
    runtimeMode: RecommendationRuntimeMode;
    lane: RecommendationLaneKey;
    items: RankedRecommendationItem[];
    page: RecommendationPageInfo;
  } | null> {
    const resolvedRuntimeMode = await this.resolveRuntimeMode(runtimeMode);
    const safeLimit = normalizePageLimit(limit, this.options.laneLimit);
    const safeOffset = normalizeOffset(offset);
    const result = await this.repository.readRecommendationLanes({
      target,
      lane,
      runtimeMode: resolvedRuntimeMode,
      offset: safeOffset,
      limit: safeLimit,
    });

    if (!result) {
      return null;
    }

    return {
      ...result,
      runtimeMode: resolvedRuntimeMode,
    };
  }

  async getRecommendationLaneCollection(
    target: RecommendationTarget,
    limit: number,
    runtimeMode?: RecommendationRuntimeMode | null
  ): Promise<{
    run: RecommendationRunSummary;
    runtimeMode: RecommendationRuntimeMode;
    lanes: RecommendationLaneCollection;
  } | null> {
    const resolvedRuntimeMode = await this.resolveRuntimeMode(runtimeMode);
    const safeLimit = normalizeLimit(limit, this.options.laneLimit);
    const result = await this.repository.readRecommendationLaneCollection({
      target,
      runtimeMode: resolvedRuntimeMode,
      limit: safeLimit,
    });

    if (!result) {
      return null;
    }

    return {
      ...result,
      runtimeMode: resolvedRuntimeMode,
    };
  }

  async getSimilarGames(params: {
    igdbGameId: string;
    platformIgdbId: number;
    target: RecommendationTarget;
    runtimeMode?: RecommendationRuntimeMode | null;
    offset: number;
    limit: number;
  }): Promise<{
    runtimeMode: RecommendationRuntimeMode;
    items: Array<{
      igdbGameId: string;
      platformIgdbId: number;
      similarity: number;
      reasons: SimilarityReasons;
    }>;
    page: RecommendationPageInfo;
  }> {
    const resolvedRuntimeMode = await this.resolveRuntimeMode(params.runtimeMode);
    const safeLimit = normalizePageLimit(params.limit, 50);
    const safeOffset = normalizeOffset(params.offset);
    const rows = await this.repository.readSimilarGames({
      igdbGameId: params.igdbGameId,
      platformIgdbId: params.platformIgdbId,
      target: params.target,
      runtimeMode: resolvedRuntimeMode,
      limit: 50,
    });
    const dedupedRows = dedupeSimilarRows(rows, 50);
    const pagedRows = dedupedRows.slice(safeOffset, safeOffset + safeLimit);
    const hasMore = dedupedRows.length > safeOffset + safeLimit;

    return {
      runtimeMode: resolvedRuntimeMode,
      items: pagedRows.map((row) => ({
        igdbGameId: row.igdbGameId,
        platformIgdbId: row.platformIgdbId,
        similarity: row.similarity,
        reasons: row.reasons,
      })),
      page: {
        offset: safeOffset,
        limit: safeLimit,
        hasMore,
        nextOffset: hasMore ? safeOffset + safeLimit : null,
      },
    };
  }

  private async ensureEmbeddings(params: {
    client: PoolClient;
    games: NormalizedGameRecord[];
    embeddingKeywordsByGame: Map<string, string[]>;
  }): Promise<Map<string, number[]>> {
    const { client, games, embeddingKeywordsByGame } = params;
    const existingRows = await this.embeddingRepository.listGameEmbeddings(client);
    const existingByKey = new Map<string, StoredGameEmbedding>();

    for (const row of existingRows) {
      existingByKey.set(buildGameKey(row.igdbGameId, row.platformIgdbId), row);
    }

    const missingOrChanged: Array<{
      game: NormalizedGameRecord;
      key: string;
      sourceHash: string;
      text: string;
    }> = [];

    for (const game of games) {
      const key = buildGameKey(game.igdbGameId, game.platformIgdbId);
      const text = buildEmbeddingText(game, {
        keywords: embeddingKeywordsByGame.get(key) ?? [],
      });
      const sourceHash = sha256({ text });
      const existing = existingByKey.get(key);

      if (
        !existing ||
        existing.sourceHash !== sourceHash ||
        existing.embeddingModel !== this.options.embeddingModel
      ) {
        missingOrChanged.push({ game, key, sourceHash, text });
      }
    }

    const generatedRows: GameEmbeddingUpsertInput[] = [];

    for (const batch of chunk(missingOrChanged, Math.max(1, this.options.embeddingBatchSize))) {
      const vectors = await this.embeddingClient.generateEmbeddings(
        batch.map((entry) => entry.text)
      );

      if (vectors.length !== batch.length) {
        throw new Error('Embedding provider returned an unexpected number of vectors.');
      }

      for (let index = 0; index < batch.length; index += 1) {
        const vector = vectors[index];

        if (vector.length !== this.options.embeddingDimensions) {
          throw new Error(
            `Embedding dimension mismatch. Expected ${String(this.options.embeddingDimensions)}, received ${String(vector.length)}.`
          );
        }

        const entry = batch[index];
        generatedRows.push({
          igdbGameId: entry.game.igdbGameId,
          platformIgdbId: entry.game.platformIgdbId,
          embedding: vector,
          embeddingModel: this.options.embeddingModel,
          sourceHash: entry.sourceHash,
        });

        existingByKey.set(entry.key, {
          igdbGameId: entry.game.igdbGameId,
          platformIgdbId: entry.game.platformIgdbId,
          embedding: vector,
          embeddingModel: this.options.embeddingModel,
          sourceHash: entry.sourceHash,
          createdAt: new Date(this.nowProvider()).toISOString(),
          updatedAt: new Date(this.nowProvider()).toISOString(),
        });
      }
    }

    if (generatedRows.length > 0) {
      await this.embeddingRepository.upsertGameEmbeddings({
        client,
        rows: generatedRows,
      });
    }

    const vectorsByGame = new Map<string, number[]>();

    for (const [key, row] of existingByKey.entries()) {
      vectorsByGame.set(key, row.embedding);
    }

    if (vectorsByGame.size < games.length) {
      throw new Error('Embedding generation did not cover all known games.');
    }

    return vectorsByGame;
  }

  private async loadHistoryByMode(
    target: RecommendationTarget,
    client: PoolClient
  ): Promise<Record<RecommendationRuntimeMode, Map<string, { recommendationCount: number }>>> {
    const record = createModeRecord<Map<string, { recommendationCount: number }>>(() => new Map());

    for (const mode of RECOMMENDATION_RUNTIME_MODES) {
      const map = await this.repository.listRecommendationHistory({
        target,
        runtimeMode: mode,
        queryable: client,
      });

      const nowMs = this.nowProvider();
      const { halfLifeHours } = repeatHistoryTiming(this.options.staleHours);
      const normalized = new Map<string, { recommendationCount: number }>();
      for (const [key, entry] of map.entries()) {
        normalized.set(key, {
          recommendationCount: decayRecommendationCount(
            entry.recommendationCount,
            entry.lastRecommendedAt,
            nowMs,
            halfLifeHours
          ),
        });
      }
      record[mode] = normalized;
    }

    return record;
  }

  private buildRecommendationsByMode(params: {
    games: NormalizedGameRecord[];
    target: RecommendationTarget;
    groupingChoices: GroupingChoices;
    scoringContext: RecommendationScoringContext;
    histories: Record<RecommendationRuntimeMode, Map<string, { recommendationCount: number }>>;
  }): Record<RecommendationRuntimeMode, RankedRecommendationItem[]> {
    const { games, target, groupingChoices, scoringContext, histories } = params;
    const candidates = selectCandidates(games, target, groupingChoices);

    return createModeRecord((runtimeMode) =>
      this.rankItems({
        candidates,
        target,
        runtimeMode,
        scoringContext,
        historyByGame: histories[runtimeMode],
        rowLimit: this.options.topLimit + RANKING_DEDUPE_BUFFER,
      })
    );
  }

  private rankItems(params: {
    candidates: NormalizedGameRecord[];
    target: RecommendationTarget;
    runtimeMode: RecommendationRuntimeMode;
    scoringContext: RecommendationScoringContext;
    historyByGame: Map<string, { recommendationCount: number }>;
    rowLimit: number;
  }): RankedRecommendationItem[] {
    const { candidates, target, runtimeMode, scoringContext, historyByGame, rowLimit } = params;
    const ranked = rankCandidates({
      context: scoringContext,
      candidates,
      target,
      runtimeMode,
      limit: Math.min(candidates.length, rowLimit),
      historyByGame,
      options: this.options,
    });

    const materialized = ranked.map((item, index) => ({
      igdbGameId: item.game.igdbGameId,
      platformIgdbId: item.game.platformIgdbId,
      rank: index + 1,
      scoreTotal: item.total,
      scoreComponents: item.components,
      explanations: buildExplanation({
        components: item.components,
        tasteMatches: item.tasteMatches,
        igdbLikedTitles: item.igdbLikedTitles,
      }),
    }));

    return dedupeByGameId(materialized, this.options.topLimit);
  }

  private buildLanesByMode(params: {
    target: RecommendationTarget;
    games: NormalizedGameRecord[];
    recommendationsByMode: Record<RecommendationRuntimeMode, RankedRecommendationItem[]>;
    scoringContext: RecommendationScoringContext;
    histories: Record<RecommendationRuntimeMode, Map<string, { recommendationCount: number }>>;
  }): Record<RecommendationRuntimeMode, RecommendationLaneCollection> {
    const { target, games, recommendationsByMode, scoringContext, histories } = params;

    if (target !== 'DISCOVERY') {
      return createModeRecord((runtimeMode) =>
        buildRecommendationLanes({
          items: recommendationsByMode[runtimeMode],
          laneLimit: this.options.laneLimit,
        })
      );
    }

    const candidates = selectCandidates(games, target);
    const gameByKey = new Map(
      candidates.map((game) => [buildGameKey(game.igdbGameId, game.platformIgdbId), game])
    );
    const gameOf = (item: RankedRecommendationItem): NormalizedGameRecord | undefined =>
      gameByKey.get(buildGameKey(item.igdbGameId, item.platformIgdbId));
    return createModeRecord((runtimeMode) => {
      const historyByGame = histories[runtimeMode];
      // Feeds store a row per platform. Ranking is quadratic and lanes show each
      // game once, so only a game's best-scoring row competes, in every source
      // any of its rows belongs to.
      const bestRowByGame = new Map<string, { game: NormalizedGameRecord; total: number }>();
      const sourcesByGame = new Map<string, Set<DiscoverySource>>();
      for (const row of scoreCandidatesBase({
        context: scoringContext,
        candidates,
        target,
        runtimeMode,
        historyByGame,
        options: this.options,
      })) {
        const id = row.game.igdbGameId;
        const best = bestRowByGame.get(id);
        if (!best || row.total > best.total) {
          bestRowByGame.set(id, row);
        }
        const sources = sourcesByGame.get(id) ?? new Set<DiscoverySource>();
        for (const source of discoverySourcesOf(row.game)) {
          sources.add(source);
        }
        sourcesByGame.set(id, sources);
      }
      const rows = [...bestRowByGame.values()].map((row) => row.game);
      const inSource = (game: NormalizedGameRecord, source: DiscoverySource): boolean =>
        sourcesByGame.get(game.igdbGameId)?.has(source) ?? false;
      // A game a feed holds counts as a feed game, even if it is also similar.
      const isFeedGame = (game: NormalizedGameRecord): boolean =>
        [...(sourcesByGame.get(game.igdbGameId) ?? [])].some((source) => source !== 'similar');
      const rank = (include: (game: NormalizedGameRecord) => boolean): RankedRecommendationItem[] =>
        this.rankItems({
          candidates: rows.filter(include),
          target,
          runtimeMode,
          scoringContext,
          historyByGame,
          rowLimit: this.options.topLimit + RANKING_DEDUPE_BUFFER,
        });

      return buildDiscoveryRecommendationLanes({
        feedItems: rank(isFeedGame),
        similarItems: rank((game) => !isFeedGame(game) && inSource(game, 'similar')),
        popularItems: rank((game) => inSource(game, 'popular')),
        recentItems: rank((game) => inSource(game, 'recent')),
        laneLimit: this.options.laneLimit,
        seriesOf: (item) => {
          const game = gameOf(item);
          return [...(game?.franchises ?? []), ...(game?.collections ?? [])].map(normalizeTokenKey);
        },
      });
    });
  }

  private computeSettingsHash(): string {
    return sha256({
      topLimit: this.options.topLimit,
      laneLimit: this.options.laneLimit,
      similarityK: this.options.similarityK,
      staleHours: this.options.staleHours,
      failureBackoffMinutes: this.options.failureBackoffMinutes,
      semanticWeight: this.options.semanticWeight,
      similarityStructuredWeight: this.options.similarityStructuredWeight,
      similaritySemanticWeight: this.options.similaritySemanticWeight,
      embeddingModel: this.options.embeddingModel,
      embeddingDimensions: this.options.embeddingDimensions,
      embeddingBatchSize: this.options.embeddingBatchSize,
      runtimeModeDefault: this.options.runtimeModeDefault,
      explorationWeight: this.options.explorationWeight,
      diversityPenaltyWeight: this.options.diversityPenaltyWeight,
      repeatPenaltyStep: this.options.repeatPenaltyStep,
      tuningMinRated: this.options.tuningMinRated,
      keywordsStructuredMax: this.options.keywordsStructuredMax,
      keywordsEmbeddingMax: this.options.keywordsEmbeddingMax,
      keywordsGlobalMaxRatio: this.options.keywordsGlobalMaxRatio,
      keywordsStructuredMaxRatio: this.options.keywordsStructuredMaxRatio,
      keywordsMinLibraryCount: this.options.keywordsMinLibraryCount,
      keywordsWeight: this.options.keywordsWeight,
      themesWeight: this.options.themesWeight,
      ratingMeanCenterWeight: this.options.ratingMeanCenterWeight,
      statusSignalWeight: this.options.statusSignalWeight,
      igdbSimilarWeight: this.options.igdbSimilarWeight,
      similarityThemeWeight: this.options.similarityThemeWeight,
      similarityGenreWeight: this.options.similarityGenreWeight,
      similaritySeriesWeight: this.options.similaritySeriesWeight,
      similarityDeveloperWeight: this.options.similarityDeveloperWeight,
      similarityPublisherWeight: this.options.similarityPublisherWeight,
      similarityKeywordWeight: this.options.similarityKeywordWeight,
      discoveryEnabled: this.options.discoveryEnabled,
      discoveryPoolSize: this.options.discoveryPoolSize,
      discoveryRefreshHours: this.options.discoveryRefreshHours,
      discoveryPopularRefreshHours: this.options.discoveryPopularRefreshHours,
      discoveryRecentRefreshHours: this.options.discoveryRecentRefreshHours,
      discoveryIgdbRequestTimeoutMs: this.options.discoveryIgdbRequestTimeoutMs,
      discoveryIgdbMaxRequestsPerSecond: this.options.discoveryIgdbMaxRequestsPerSecond,
      modelVersion: 'recommendation-v5-discovery-balance',
    });
  }

  private computeInputHash(
    games: NormalizedGameRecord[],
    target: RecommendationTarget,
    keywordArtifacts: {
      embeddingKeywordsByGame: Map<string, string[]>;
      structuredKeywordsByGame: Map<string, string[]>;
    },
    groupingChoices: GroupingChoices
  ): string {
    const material = games
      .map((game) => ({
        igdbGameId: game.igdbGameId,
        platformIgdbId: game.platformIgdbId,
        listType: game.listType,
        discoverySources: [...discoverySourcesOf(game)].sort(),
        status: game.status,
        rating: game.rating,
        createdAt: game.createdAt,
        updatedAt: game.updatedAt,
        releaseYear: game.releaseYear,
        runtimeHours: game.runtimeHours,
        summary: game.summary,
        storyline: game.storyline,
        reviewScore: game.reviewScore,
        reviewSource: game.reviewSource,
        metacriticScore: game.metacriticScore,
        mobyScore: game.mobyScore,
        genres: [...game.genres].sort(),
        themes: [...game.themes].sort(),
        keywords: [...game.keywords].sort(),
        developers: [...game.developers].sort(),
        publishers: [...game.publishers].sort(),
        franchises: [...game.franchises].sort(),
        collections: [...game.collections].sort(),
        similarGameIgdbIds: [...game.similarGameIgdbIds].sort(),
      }))
      .sort((left, right) => {
        if (left.igdbGameId !== right.igdbGameId) {
          return left.igdbGameId < right.igdbGameId ? -1 : 1;
        }

        return left.platformIgdbId - right.platformIgdbId;
      });

    return sha256({
      target,
      ...(target === 'BACKLOG'
        ? {
            ungroupedGameIds: [...groupingChoices.ungroupedGameIds].sort(),
            primaryPlatforms: [...groupingChoices.primaryPlatforms].sort(([left], [right]) =>
              left < right ? -1 : 1
            ),
          }
        : {}),
      material,
      keywordArtifacts: {
        embedding: [...keywordArtifacts.embeddingKeywordsByGame.entries()]
          .map(([key, keywords]) => ({ key, keywords: [...keywords].sort() }))
          .sort((left, right) => left.key.localeCompare(right.key, 'en')),
        structured: [...keywordArtifacts.structuredKeywordsByGame.entries()]
          .map(([key, keywords]) => ({ key, keywords: [...keywords].sort() }))
          .sort((left, right) => left.key.localeCompare(right.key, 'en')),
      },
    });
  }

  private buildKeywordArtifacts(games: NormalizedGameRecord[]): {
    embeddingKeywordsByGame: Map<string, string[]>;
    structuredKeywordsByGame: Map<string, string[]>;
  } {
    return buildKeywordArtifacts(games, {
      globalMaxRatio: this.options.keywordsGlobalMaxRatio,
      structuredMaxRatio: this.options.keywordsStructuredMaxRatio,
      minLibraryCount: this.options.keywordsMinLibraryCount,
      structuredMax: this.options.keywordsStructuredMax,
      embeddingMax: this.options.keywordsEmbeddingMax,
    });
  }

  private async refreshDiscoveryPool(params: {
    client: PoolClient;
    force: boolean;
    games: NormalizedGameRecord[];
  }): Promise<void> {
    const { client, force, games } = params;
    const preferredPlatformIds = [
      ...new Set(
        games
          .filter((game) => game.listType === 'collection' || game.listType === 'wishlist')
          .map((game) => game.platformIgdbId)
          .filter((id) => Number.isInteger(id) && id > 0)
      ),
    ];
    const strictExcludedGameIds = new Set(
      games
        .filter(
          (game) =>
            game.listType === 'collection' ||
            game.listType === 'wishlist' ||
            game.status === 'completed' ||
            game.status === 'dropped'
        )
        .map((game) => game.igdbGameId.trim())
    );
    const nowIso = new Date(this.nowProvider()).toISOString();
    let feedsRewritten = false;

    for (const source of ['popular', 'recent'] as const) {
      const refreshMarkerKey = `recommendations.discovery.source_last_refreshed.${source}`;
      const refreshMarker = await this.repository.getSetting(refreshMarkerKey, client);
      const latestUpdatedAt = await this.repository.getDiscoveryPoolLatestUpdatedAt({
        queryable: client,
        source,
      });

      const referenceTimestamp = Date.parse(refreshMarker ?? latestUpdatedAt ?? '');
      const refreshHours =
        source === 'popular'
          ? this.options.discoveryPopularRefreshHours
          : this.options.discoveryRecentRefreshHours;
      const stale =
        !Number.isFinite(referenceTimestamp) ||
        this.nowProvider() - referenceTimestamp >= refreshHours * 60 * 60 * 1000;

      if (!force && !stale) {
        continue;
      }

      const fetched = await this.discoveryClient.fetchDiscoveryCandidatesBySource({
        source,
        poolSize: this.options.discoveryPoolSize,
        preferredPlatformIds,
      });

      const upsertRows = fetched
        .filter((row) => !strictExcludedGameIds.has(row.igdbGameId.trim()))
        .map((row) => ({
          igdbGameId: row.igdbGameId,
          platformIgdbId: row.platformIgdbId,
          payload: buildDiscoveryPayload(row),
        }));

      const sourceHash = sha256(
        upsertRows
          .map((row) => ({
            key: buildGameKey(row.igdbGameId, row.platformIgdbId),
            payload: row.payload,
          }))
          .sort((left, right) => left.key.localeCompare(right.key, 'en'))
      );
      const sourceHashKey = `recommendations.discovery.source_hash.${source}`;
      const existingHash = await this.repository.getSetting(sourceHashKey, client);

      if (force || existingHash !== sourceHash) {
        await this.repository.upsertDiscoveryGames({
          client,
          rows: upsertRows,
        });
        const keepKeys = upsertRows.map((row) => buildGameKey(row.igdbGameId, row.platformIgdbId));
        await this.repository.pruneDiscoveryGamesBySource({
          client,
          source,
          keepKeys,
        });
        await this.repository.upsertSetting({
          queryable: client,
          settingKey: sourceHashKey,
          settingValue: sourceHash,
        });
        feedsRewritten = true;
      }

      await this.repository.upsertSetting({
        queryable: client,
        settingKey: refreshMarkerKey,
        settingValue: nowIso,
      });
    }

    await this.refreshSimilarDiscoverySource({
      client,
      force: force || feedsRewritten,
      games,
      preferredPlatformIds,
      excludedGameIds: strictExcludedGameIds,
    });

    // No HLTB or Metacritic lookups here: they take long enough (45 s timeout
    // each) to hold up every rebuild behind this one. The general worker's
    // scheduled enrichment (every 30 minutes by default) fills new games in, and
    // the next rebuild ranks them with that data.
  }

  /**
   * The "similar" source: games IGDB lists as similar to the user's favorites.
   * Runs after the feeds and works from what they actually stored, so a game
   * held by a feed keeps its feed label and is never stored twice. Unlike the
   * feeds it always writes: another source may have relabeled or pruned its
   * rows since, which an unchanged fetch hash would hide.
   */
  private async refreshSimilarDiscoverySource(params: {
    client: PoolClient;
    force: boolean;
    games: NormalizedGameRecord[];
    preferredPlatformIds: number[];
    excludedGameIds: Set<string>;
  }): Promise<void> {
    const { client, force, games, preferredPlatformIds, excludedGameIds } = params;
    const refreshMarkerKey = 'recommendations.discovery.source_last_refreshed.similar';
    const seedHashKey = 'recommendations.discovery.similar_seed_hash';
    const seeds = buildSimilarDiscoverySeeds({
      games,
      signalModel: buildTasteSignalModel(games, this.options),
      excludedGameIds,
    });
    // Ids only: with mean-centered ratings any new rating shifts every weight.
    const seedHash = sha256(seeds.map((seed) => seed.igdbGameId).sort());
    const refreshedAt = Date.parse(
      (await this.repository.getSetting(refreshMarkerKey, client)) ?? ''
    );
    const stale =
      !Number.isFinite(refreshedAt) ||
      this.nowProvider() - refreshedAt >=
        this.options.discoveryPopularRefreshHours * 60 * 60 * 1000;
    const seedsChanged = (await this.repository.getSetting(seedHashKey, client)) !== seedHash;

    if (!force && !stale && !seedsChanged) {
      return;
    }

    let fetched: DiscoveryCandidateRecord[];
    try {
      fetched = await this.discoveryClient.fetchDiscoveryCandidatesByIds({
        seeds,
        preferredPlatformIds,
      });
    } catch (error) {
      // Optional source: rank the existing pool and retry on the next rebuild.
      console.warn('[recommendations] similar_discovery_fetch_failed', {
        error: error instanceof Error ? error.message : String(error),
      });
      await this.repository.upsertSetting({
        queryable: client,
        settingKey: seedHashKey,
        settingValue: '',
      });
      return;
    }

    // By game, not platform: ranking dedupes by game, so a second platform row
    // could outrank the feed's row and take the game out of its lane.
    const feedGameIds = new Set(
      (await this.repository.listNormalizedGames(client))
        .filter(
          (game) =>
            game.listType === 'discovery' &&
            discoverySourcesOf(game).some((source) => source !== 'similar')
        )
        .map((game) => game.igdbGameId)
    );
    const rows = fetched
      .filter((row) => !excludedGameIds.has(row.igdbGameId) && !feedGameIds.has(row.igdbGameId))
      .map((row) => ({
        igdbGameId: row.igdbGameId,
        platformIgdbId: row.platformIgdbId,
        payload: buildDiscoveryPayload(row),
      }));

    await this.repository.upsertDiscoveryGames({ client, rows });
    await this.repository.pruneDiscoveryGamesBySource({
      client,
      source: 'similar',
      keepKeys: rows.map((row) => buildGameKey(row.igdbGameId, row.platformIgdbId)),
    });
    for (const [settingKey, settingValue] of [
      [refreshMarkerKey, new Date(this.nowProvider()).toISOString()],
      [seedHashKey, seedHash],
    ]) {
      await this.repository.upsertSetting({ queryable: client, settingKey, settingValue });
    }
  }

  private isStale(run: RecommendationRunSummary): boolean {
    const timestamp = Date.parse(run.finishedAt ?? run.startedAt);

    if (!Number.isFinite(timestamp)) {
      return true;
    }

    const staleMs = this.options.staleHours * 60 * 60 * 1000;
    return this.nowProvider() - timestamp >= staleMs;
  }

  private isFailureBackoffActive(run: RecommendationRunSummary | null): boolean {
    if (!run || run.status !== 'FAILED') {
      return false;
    }

    const timestamp = Date.parse(run.finishedAt ?? run.startedAt);

    if (!Number.isFinite(timestamp)) {
      return false;
    }

    const backoffMs = this.options.failureBackoffMinutes * 60 * 1000;
    return this.nowProvider() - timestamp < backoffMs;
  }
}

function createModeRecord<T>(
  factory: (mode: RecommendationRuntimeMode) => T
): Record<RecommendationRuntimeMode, T> {
  return {
    NEUTRAL: factory('NEUTRAL'),
    SHORT: factory('SHORT'),
    LONG: factory('LONG'),
  };
}

function dedupeByGameId(
  items: RankedRecommendationItem[],
  limit: number
): RankedRecommendationItem[] {
  const deduped: RankedRecommendationItem[] = [];
  const seen = new Set<string>();
  const safeLimit = Math.max(1, limit);

  for (const item of items) {
    if (seen.has(item.igdbGameId)) {
      continue;
    }

    seen.add(item.igdbGameId);
    deduped.push({
      ...item,
      rank: deduped.length + 1,
    });

    if (deduped.length >= safeLimit) {
      break;
    }
  }

  return deduped;
}

function dedupeSimilarRows(
  rows: Array<{
    igdbGameId: string;
    platformIgdbId: number;
    similarity: number;
    reasons: SimilarityReasons;
  }>,
  limit: number
): Array<{
  igdbGameId: string;
  platformIgdbId: number;
  similarity: number;
  reasons: SimilarityReasons;
}> {
  const deduped: Array<{
    igdbGameId: string;
    platformIgdbId: number;
    similarity: number;
    reasons: SimilarityReasons;
  }> = [];
  const seen = new Set<string>();
  const safeLimit = Math.max(1, limit);

  for (const row of rows) {
    if (seen.has(row.igdbGameId)) {
      continue;
    }

    seen.add(row.igdbGameId);
    deduped.push(row);

    if (deduped.length >= safeLimit) {
      break;
    }
  }

  return deduped;
}

function normalizeLimit(value: number, max: number): number {
  if (!Number.isInteger(value) || value <= 0) {
    return Math.min(20, max);
  }

  return Math.min(value, max);
}

function normalizePageLimit(value: number, max: number): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    return Math.min(10, max, MAX_RECOMMENDATION_PAGE_LIMIT);
  }

  return Math.min(value, max, MAX_RECOMMENDATION_PAGE_LIMIT);
}

function normalizeOffset(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    return 0;
  }

  return Math.min(value, MAX_RECOMMENDATION_PAGE_OFFSET);
}

function sha256(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function chunk<T>(items: T[], size: number): T[][] {
  if (items.length === 0) {
    return [];
  }

  const chunks: T[][] = [];

  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }

  return chunks;
}

function buildDiscoveryPayload(row: DiscoveryCandidateRecord): Record<string, unknown> {
  return {
    ...row.payload,
    listType: 'discovery',
    status: null,
    rating: null,
    createdAt: null,
    updatedAt: null,
    discoverySource: row.source,
    discoverySources: [row.source],
    discoverySourceScore: row.sourceScore,
  };
}

export function parseRecommendationTarget(value: unknown): RecommendationTarget | null {
  if (value === 'BACKLOG' || value === 'WISHLIST' || value === 'DISCOVERY') {
    return value;
  }

  if (typeof value === 'string') {
    const normalized = normalizeTokenKey(value).toUpperCase();
    if (normalized === 'BACKLOG' || normalized === 'WISHLIST' || normalized === 'DISCOVERY') {
      return normalized;
    }
  }

  return null;
}

export function parseRuntimeModeOrNull(value: unknown): RecommendationRuntimeMode | null {
  const parsed = parseRecommendationRuntimeMode(value);
  return parsed;
}
