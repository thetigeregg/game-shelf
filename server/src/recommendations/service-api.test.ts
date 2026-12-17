import assert from 'node:assert/strict';
import test from 'node:test';
import { RecommendationService } from './service.js';
import type {
  NormalizedGameRecord,
  RankedRecommendationItem,
  RecommendationLaneKey,
  RecommendationRunSummary,
  RecommendationRuntimeMode,
} from './types.js';

const NOW = Date.parse('2026-03-03T10:00:00.000Z');

function baseOptions() {
  return {
    topLimit: 200,
    laneLimit: 20,
    similarityK: 20,
    staleHours: 24,
    failureBackoffMinutes: 120,
    semanticWeight: 2,
    similarityStructuredWeight: 0.6,
    similaritySemanticWeight: 0.4,
    embeddingModel: 'text-embedding-3-small',
    embeddingDimensions: 3,
    embeddingBatchSize: 32,
    runtimeModeDefault: 'NEUTRAL' as RecommendationRuntimeMode,
    explorationWeight: 0.3,
    diversityPenaltyWeight: 0.5,
    repeatPenaltyStep: 0.2,
    tuningMinRated: 8,
    keywordsStructuredMax: 100,
    keywordsEmbeddingMax: 40,
    keywordsGlobalMaxRatio: 0.7,
    keywordsStructuredMaxRatio: 0.3,
    keywordsMinLibraryCount: 3,
    keywordsWeight: 0.6,
    themesWeight: 1.3,
    ratingMeanCenterWeight: 0,
    statusSignalWeight: 0,
    igdbSimilarWeight: 0,
    similarityThemeWeight: 0.35,
    similarityGenreWeight: 0.25,
    similaritySeriesWeight: 0.2,
    similarityDeveloperWeight: 0.1,
    similarityPublisherWeight: 0.1,
    similarityKeywordWeight: 0.05,
    discoveryEnabled: false,
    discoveryPoolSize: 2000,
    discoveryRefreshHours: 24,
    discoveryPopularRefreshHours: 24,
    discoveryRecentRefreshHours: 6,
    discoveryIgdbRequestTimeoutMs: 15000,
    discoveryIgdbMaxRequestsPerSecond: 4,
  };
}

function sampleRun(overrides: Partial<RecommendationRunSummary> = {}): RecommendationRunSummary {
  return {
    id: 1,
    target: 'BACKLOG',
    status: 'SUCCESS',
    settingsHash: 'settings',
    inputHash: 'input',
    startedAt: new Date(NOW - 1_000).toISOString(),
    finishedAt: new Date(NOW).toISOString(),
    error: null,
    ...overrides,
  };
}

function sampleGame(): NormalizedGameRecord {
  return {
    igdbGameId: '100',
    platformIgdbId: 6,
    title: 'Game',
    listType: 'collection',
    discoverySource: null,
    status: null,
    rating: 4.5,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    releaseYear: 2024,
    runtimeHours: 12,
    summary: 'summary',
    storyline: 'story',
    reviewScore: 85,
    reviewSource: 'metacritic',
    metacriticScore: 85,
    mobyScore: null,
    genres: ['Action'],
    themes: ['Fantasy'],
    keywords: ['co-op'],
    developers: ['Nintendo'],
    publishers: ['Nintendo'],
    franchises: ['Mario'],
    collections: ['Super Mario'],
    similarGameIgdbIds: [],
  };
}

function sampleItem(): RankedRecommendationItem {
  return {
    igdbGameId: '100',
    platformIgdbId: 6,
    rank: 1,
    scoreTotal: 1,
    scoreComponents: {
      taste: 1,
      novelty: 0,
      runtimeFit: 0,
      criticBoost: 0,
      recencyBoost: 0,
      semantic: 0,
      exploration: 0,
      diversityPenalty: 0,
      repeatPenalty: 0,
      igdbSimilar: 0,
    },
    explanations: {
      headline: 'h',
      bullets: [],
      matchedTokens: {
        genres: [],
        developers: [],
        publishers: [],
        franchises: [],
        collections: [],
        themes: [],
        keywords: [],
      },
    },
  };
}

void test('service resolves runtime mode and read APIs with safe limits', async () => {
  const readTopCalls: Array<{ limit: number; runtimeMode: RecommendationRuntimeMode }> = [];
  const readLaneCalls: Array<{
    lane: RecommendationLaneKey;
    offset: number;
    limit: number;
    runtimeMode: RecommendationRuntimeMode;
  }> = [];
  const readLaneCollectionCalls: Array<{ limit: number; runtimeMode: RecommendationRuntimeMode }> =
    [];
  const readSimilarCalls: Array<{ limit: number; runtimeMode: RecommendationRuntimeMode }> = [];

  const repository = {
    getRuntimeModeDefault: () => Promise.resolve('SHORT' as const),
    readTopRecommendations: (params: { limit: number; runtimeMode: RecommendationRuntimeMode }) => {
      readTopCalls.push({ limit: params.limit, runtimeMode: params.runtimeMode });
      return Promise.resolve({ run: sampleRun(), items: [sampleItem()] });
    },
    readRecommendationLanes: (params: {
      lane: RecommendationLaneKey;
      offset: number;
      limit: number;
      runtimeMode: RecommendationRuntimeMode;
    }) => {
      readLaneCalls.push({
        lane: params.lane,
        offset: params.offset,
        limit: params.limit,
        runtimeMode: params.runtimeMode,
      });
      return Promise.resolve({
        run: sampleRun(),
        lane: params.lane,
        items: [sampleItem()],
        page: { offset: params.offset, limit: params.limit, hasMore: false, nextOffset: null },
      });
    },
    readRecommendationLaneCollection: (params: {
      limit: number;
      runtimeMode: RecommendationRuntimeMode;
    }) => {
      readLaneCollectionCalls.push({ limit: params.limit, runtimeMode: params.runtimeMode });
      return Promise.resolve({
        run: sampleRun(),
        lanes: {
          overall: [sampleItem()],
          hiddenGems: [],
          exploration: [],
          blended: [],
          popular: [],
          recent: [],
        },
      });
    },
    readSimilarGames: (params: { limit: number; runtimeMode: RecommendationRuntimeMode }) => {
      readSimilarCalls.push({ limit: params.limit, runtimeMode: params.runtimeMode });
      return Promise.resolve([
        {
          igdbGameId: '200',
          platformIgdbId: 6,
          similarity: 0.9,
          reasons: {
            summary: 's',
            structuredSimilarity: 0.8,
            semanticSimilarity: 0.9,
            blendedSimilarity: 0.85,
            sharedTokens: {
              genres: [],
              developers: [],
              publishers: [],
              franchises: [],
              collections: [],
              themes: [],
              keywords: [],
            },
          },
        },
        {
          igdbGameId: '200',
          platformIgdbId: 48,
          similarity: 0.85,
          reasons: {
            summary: 'duplicate platform',
            structuredSimilarity: 0.7,
            semanticSimilarity: 0.8,
            blendedSimilarity: 0.75,
            sharedTokens: {
              genres: [],
              developers: [],
              publishers: [],
              franchises: [],
              collections: [],
              themes: [],
              keywords: [],
            },
          },
        },
        {
          igdbGameId: '201',
          platformIgdbId: 6,
          similarity: 0.82,
          reasons: {
            summary: 'next',
            structuredSimilarity: 0.6,
            semanticSimilarity: 0.7,
            blendedSimilarity: 0.65,
            sharedTokens: {
              genres: [],
              developers: [],
              publishers: [],
              franchises: [],
              collections: [],
              themes: [],
              keywords: [],
            },
          },
        },
      ]);
    },
  };

  const service = new RecommendationService(repository as never, baseOptions(), {
    nowProvider: () => NOW,
  });

  assert.equal(await service.resolveRuntimeMode('LONG'), 'LONG');
  assert.equal(await service.resolveRuntimeMode(undefined), 'SHORT');
  const top = await service.getTopRecommendations('BACKLOG', 999, undefined);
  assert.ok(top);
  assert.equal(top.runtimeMode, 'SHORT');
  const lanesResponse = await service.getRecommendationLanes('BACKLOG', 'overall', 0, 0, null);
  assert.ok(lanesResponse);
  const laneCollectionResponse = await service.getRecommendationLaneCollection(
    'BACKLOG',
    999,
    null
  );
  assert.ok(laneCollectionResponse);
  const similar = await service.getSimilarGames({
    target: 'BACKLOG',
    igdbGameId: '100',
    platformIgdbId: 6,
    runtimeMode: 'LONG',
    offset: 1,
    limit: 999,
  });
  assert.equal(similar.runtimeMode, 'LONG');
  assert.equal(similar.items.length, 1);
  assert.deepEqual(
    similar.items.map((item) => item.igdbGameId),
    ['201']
  );
  assert.deepEqual(similar.page, { offset: 1, limit: 50, hasMore: false, nextOffset: null });
  assert.deepEqual(readTopCalls, [{ limit: 200, runtimeMode: 'SHORT' }]);
  assert.deepEqual(readLaneCalls, [
    { lane: 'overall', offset: 0, limit: 10, runtimeMode: 'SHORT' },
  ]);
  assert.deepEqual(readLaneCollectionCalls, [{ limit: 20, runtimeMode: 'SHORT' }]);
  assert.deepEqual(readSimilarCalls, [{ limit: 50, runtimeMode: 'LONG' }]);
});

void test('service caps recommendation lane offsets to a practical safe maximum', async () => {
  const readLaneCalls: Array<{
    lane: RecommendationLaneKey;
    offset: number;
    limit: number;
    runtimeMode: RecommendationRuntimeMode;
  }> = [];

  const repository = {
    getRuntimeModeDefault: () => Promise.resolve('SHORT' as const),
    readRecommendationLanes: (params: {
      lane: RecommendationLaneKey;
      offset: number;
      limit: number;
      runtimeMode: RecommendationRuntimeMode;
    }) => {
      readLaneCalls.push({
        lane: params.lane,
        offset: params.offset,
        limit: params.limit,
        runtimeMode: params.runtimeMode,
      });
      return Promise.resolve({
        run: sampleRun(),
        lane: params.lane,
        items: [sampleItem()],
        page: { offset: params.offset, limit: params.limit, hasMore: false, nextOffset: null },
      });
    },
  };

  const service = new RecommendationService(repository as never, baseOptions(), {
    nowProvider: () => NOW,
  });

  const result = await service.getRecommendationLanes('BACKLOG', 'overall', 5000, 5, undefined);

  assert.ok(result);
  assert.equal(result.page.offset, 1000);
  assert.deepEqual(readLaneCalls, [
    { lane: 'overall', offset: 1000, limit: 5, runtimeMode: 'SHORT' },
  ]);
});

void test('service normalizes invalid similar pagination inputs and reports next page state', async () => {
  const readSimilarCalls: Array<{ limit: number; runtimeMode: RecommendationRuntimeMode }> = [];

  const repository = {
    getRuntimeModeDefault: () => Promise.resolve('SHORT' as const),
    readSimilarGames: (params: { limit: number; runtimeMode: RecommendationRuntimeMode }) => {
      readSimilarCalls.push({ limit: params.limit, runtimeMode: params.runtimeMode });
      return Promise.resolve(
        Array.from({ length: 12 }, (_, index) => ({
          igdbGameId: String(500 + index),
          platformIgdbId: 6,
          similarity: 0.9 - index * 0.01,
          reasons: {
            summary: `similar-${String(index)}`,
            structuredSimilarity: 0.8,
            semanticSimilarity: 0.9,
            blendedSimilarity: 0.85,
            sharedTokens: {
              genres: [],
              developers: [],
              publishers: [],
              franchises: [],
              collections: [],
              themes: [],
              keywords: [],
            },
          },
        }))
      );
    },
  };

  const service = new RecommendationService(repository as never, baseOptions(), {
    nowProvider: () => NOW,
  });

  const result = await service.getSimilarGames({
    target: 'BACKLOG',
    igdbGameId: '100',
    platformIgdbId: 6,
    runtimeMode: null,
    offset: -10,
    limit: 0,
  });

  assert.equal(result.runtimeMode, 'SHORT');
  assert.equal(result.items.length, 10);
  assert.equal(result.items[0]?.igdbGameId, '500');
  assert.deepEqual(result.page, { offset: 0, limit: 10, hasMore: true, nextOffset: 10 });
  assert.deepEqual(readSimilarCalls, [{ limit: 50, runtimeMode: 'SHORT' }]);
});

void test('service enqueues rebuild when stale or missing', async () => {
  const queued: Array<{ target: string; force: boolean; triggeredBy: string; reason: string }> = [];
  const repository = {
    getLatestSuccessfulRun: () => Promise.resolve(null),
    enqueueRecommendationRebuildJob: (params: {
      target: string;
      force: boolean;
      triggeredBy: string;
      reason: string;
    }) => {
      queued.push(params);
      return Promise.resolve({ jobId: 44, deduped: false });
    },
  };

  const service = new RecommendationService(repository as never, baseOptions(), {
    nowProvider: () => NOW,
  });

  const missing = await service.ensureRebuildQueuedIfStale('BACKLOG', 'stale-read');
  assert.equal(missing.queued, true);
  assert.equal(missing.reason, 'missing');
  assert.equal(missing.jobId, 44);
  assert.equal(queued[0]?.reason, 'missing');
});

void test('service does not enqueue rebuild when latest run is fresh', async () => {
  const repository = {
    getLatestSuccessfulRun: () => Promise.resolve(sampleRun()),
    enqueueRecommendationRebuildJob: () => {
      throw new Error('should_not_enqueue');
    },
  };

  const service = new RecommendationService(repository as never, baseOptions(), {
    nowProvider: () => NOW,
  });

  const fresh = await service.ensureRebuildQueuedIfStale('BACKLOG', 'stale-read');
  assert.equal(fresh.queued, false);
  assert.equal(fresh.reason, 'fresh');
  assert.equal(fresh.jobId, null);
});

void test('service returns LOCKED when target lock cannot be acquired', async () => {
  const repository = {
    withTargetLock: () => Promise.resolve({ acquired: false as const }),
  };

  const service = new RecommendationService(repository as never, baseOptions(), {
    nowProvider: () => NOW,
  });

  const result = await service.rebuild({ target: 'BACKLOG' });
  assert.deepEqual(result, {
    target: 'BACKLOG',
    status: 'LOCKED',
  });
});

void test('service skips scheduler rebuild during failure backoff', async () => {
  const repository = {
    withTargetLock: async (target: string, callback: (client: object) => Promise<unknown>) => ({
      acquired: true as const,
      value: await callback({}),
    }),
    getLatestRun: () =>
      Promise.resolve(
        sampleRun({
          status: 'FAILED',
          startedAt: new Date(NOW - 5 * 60 * 1000).toISOString(),
          finishedAt: new Date(NOW - 5 * 60 * 1000).toISOString(),
        })
      ),
  };

  const service = new RecommendationService(repository as never, baseOptions(), {
    nowProvider: () => NOW,
  });

  const result = await service.rebuild({
    target: 'BACKLOG',
    triggeredBy: 'scheduler',
  });
  assert.deepEqual(result, {
    target: 'BACKLOG',
    status: 'BACKOFF_SKIPPED',
  });
});

void test('service rebuild runs success path and supports stale checks', async () => {
  const createdRuns: Array<{ settingsHash: string; inputHash: string }> = [];
  let finalizeCalled = 0;

  const repository = {
    withTargetLock: async (_target: string, callback: (client: object) => Promise<unknown>) => ({
      acquired: true as const,
      value: await callback({}),
    }),
    getLatestRun: () => Promise.resolve(null),
    listNormalizedGames: () => Promise.resolve([sampleGame()]),
    getSetting: () => Promise.resolve(null),
    listRecommendationHistory: () => Promise.resolve(new Map()),
    getLatestSuccessfulRun: () => Promise.resolve(null),
    createRun: (params: { settingsHash: string; inputHash: string }) => {
      createdRuns.push({ settingsHash: params.settingsHash, inputHash: params.inputHash });
      return Promise.resolve(5);
    },
    finalizeRunSuccess: () => {
      finalizeCalled += 1;
      return Promise.resolve();
    },
    markRunFailed: () => {
      assert.fail('markRunFailed should not be called in success path');
    },
    getLatestSuccessfulRunForTarget: () => Promise.resolve(null),
  };

  const embeddingRepository = {
    listGameEmbeddings: () => Promise.resolve([]),
    upsertGameEmbeddings: () => Promise.resolve(undefined),
  };
  const embeddingClient = {
    generateEmbeddings: () => Promise.resolve([[0.1, 0.2, 0.3]]),
  };

  const service = new RecommendationService(repository as never, baseOptions(), {
    embeddingRepository: embeddingRepository as never,
    embeddingClient,
    nowProvider: () => NOW,
  });

  const result = await service.rebuild({
    target: 'BACKLOG',
    force: true,
  });
  assert.deepEqual(result, {
    target: 'BACKLOG',
    runId: 5,
    status: 'SUCCESS',
  });
  assert.equal(createdRuns.length, 1);
  assert.equal(finalizeCalled, 1);

  const freshRepository = {
    ...repository,
    getLatestSuccessfulRun: () =>
      Promise.resolve(
        sampleRun({
          finishedAt: new Date(NOW - 60_000).toISOString(),
        })
      ),
  };
  const freshService = new RecommendationService(freshRepository as never, baseOptions(), {
    embeddingRepository: embeddingRepository as never,
    embeddingClient,
    nowProvider: () => NOW,
  });
  const staleResult = await freshService.rebuildIfStale('BACKLOG', 'scheduler');
  assert.equal(staleResult, null);
});

void test('service handles null top/lanes reads and stale-triggered rebuild path', async () => {
  const repository = {
    getRuntimeModeDefault: () => Promise.resolve(null),
    readTopRecommendations: () => Promise.resolve(null),
    readRecommendationLanes: () => Promise.resolve(null),
    getLatestSuccessfulRun: () =>
      Promise.resolve(
        sampleRun({
          finishedAt: new Date(NOW - 48 * 60 * 60 * 1000).toISOString(),
        })
      ),
    withTargetLock: () => Promise.resolve({ acquired: false as const }),
  };

  const service = new RecommendationService(repository as never, baseOptions(), {
    nowProvider: () => NOW,
  });

  assert.equal(await service.getTopRecommendations('BACKLOG', 10, undefined), null);
  assert.equal(await service.getRecommendationLanes('BACKLOG', 'overall', 0, 10, undefined), null);
  const staleResult = await service.rebuildIfStale('BACKLOG', 'scheduler');
  assert.deepEqual(staleResult, {
    target: 'BACKLOG',
    status: 'LOCKED',
  });
});

void test('service rebuild returns SKIPPED when input/settings hashes match latest success', async () => {
  let latestSuccessful: RecommendationRunSummary | null = null;
  const settings = new Map<string, string>();
  const repository = {
    withTargetLock: async (_target: string, callback: (client: object) => Promise<unknown>) => ({
      acquired: true as const,
      value: await callback({}),
    }),
    getLatestRun: () => Promise.resolve(null),
    listNormalizedGames: () => Promise.resolve([sampleGame()]),
    getSetting: (key: string) => Promise.resolve(settings.get(key) ?? null),
    listRecommendationHistory: () => Promise.resolve(new Map()),
    getLatestSuccessfulRun: () => Promise.resolve(latestSuccessful),
    createRun: (params: { settingsHash: string; inputHash: string }) => {
      latestSuccessful = sampleRun({
        id: 77,
        settingsHash: params.settingsHash,
        inputHash: params.inputHash,
      });
      return Promise.resolve(77);
    },
    finalizeRunSuccess: () => Promise.resolve(undefined),
    markRunFailed: () => {
      assert.fail('markRunFailed should not be called');
    },
  };

  const embeddingRepository = {
    listGameEmbeddings: () => Promise.resolve([]),
    upsertGameEmbeddings: () => Promise.resolve(undefined),
  };
  const embeddingClient = {
    generateEmbeddings: () => Promise.resolve([[0.1, 0.2, 0.3]]),
  };

  const service = new RecommendationService(repository as never, baseOptions(), {
    embeddingRepository: embeddingRepository as never,
    embeddingClient,
    nowProvider: () => NOW,
  });

  const first = await service.rebuild({ target: 'BACKLOG', force: true });
  assert.equal(first.status, 'SUCCESS');

  const second = await service.rebuild({ target: 'BACKLOG', force: false });
  assert.deepEqual(second, {
    target: 'BACKLOG',
    runId: 77,
    status: 'SKIPPED',
    reusedRunId: 77,
  });

  // "Don't group" and primary picks change what BACKLOG can recommend, so each one rebuilds.
  settings.set('game-shelf:multi-platform:ungrouped', '["100"]');
  const third = await service.rebuild({ target: 'BACKLOG', force: false });
  assert.equal(third.status, 'SUCCESS');
  settings.set('game-shelf:multi-platform:primary', '{"100":6}');
  const fourth = await service.rebuild({ target: 'BACKLOG', force: false });
  assert.equal(fourth.status, 'SUCCESS');
});

void test('service rebuild reruns when only IGDB similar-games lists change', async () => {
  let latestSuccessful: RecommendationRunSummary | null = null;
  let games = [sampleGame()];
  const repository = {
    withTargetLock: async (_target: string, callback: (client: object) => Promise<unknown>) => ({
      acquired: true as const,
      value: await callback({}),
    }),
    getLatestRun: () => Promise.resolve(null),
    listNormalizedGames: () => Promise.resolve(games),
    getSetting: () => Promise.resolve(null),
    listRecommendationHistory: () => Promise.resolve(new Map()),
    getLatestSuccessfulRun: () => Promise.resolve(latestSuccessful),
    createRun: (params: { settingsHash: string; inputHash: string }) => {
      latestSuccessful = sampleRun({
        id: 78,
        settingsHash: params.settingsHash,
        inputHash: params.inputHash,
      });
      return Promise.resolve(78);
    },
    finalizeRunSuccess: () => Promise.resolve(undefined),
    markRunFailed: () => {
      assert.fail('markRunFailed should not be called');
    },
  };
  const service = new RecommendationService(repository as never, baseOptions(), {
    embeddingRepository: {
      listGameEmbeddings: () => Promise.resolve([]),
      upsertGameEmbeddings: () => Promise.resolve(undefined),
    } as never,
    embeddingClient: { generateEmbeddings: () => Promise.resolve([[0.1, 0.2, 0.3]]) },
    nowProvider: () => NOW,
  });

  assert.equal((await service.rebuild({ target: 'BACKLOG', force: true })).status, 'SUCCESS');
  assert.equal((await service.rebuild({ target: 'BACKLOG', force: false })).status, 'SKIPPED');

  games = [{ ...sampleGame(), similarGameIgdbIds: ['999'] }];
  assert.equal((await service.rebuild({ target: 'BACKLOG', force: false })).status, 'SUCCESS');
});

void test('service rebuild skip check ignores recommendation history count churn', async () => {
  let latestSuccessful: RecommendationRunSummary | null = null;
  let createRunCalls = 0;
  let listHistoryCalls = 0;
  const repository = {
    withTargetLock: async (_target: string, callback: (client: object) => Promise<unknown>) => ({
      acquired: true as const,
      value: await callback({}),
    }),
    getLatestRun: () => Promise.resolve(null),
    listNormalizedGames: () => Promise.resolve([sampleGame()]),
    getSetting: () => Promise.resolve(null),
    listRecommendationHistory: () => {
      const rebuildRound = Math.floor(listHistoryCalls / 3);
      listHistoryCalls += 1;
      return Promise.resolve(
        new Map([['100::6', { recommendationCount: rebuildRound + 1, lastRecommendedAt: '' }]])
      );
    },
    getLatestSuccessfulRun: () => Promise.resolve(latestSuccessful),
    createRun: (params: { settingsHash: string; inputHash: string }) => {
      createRunCalls += 1;
      latestSuccessful = sampleRun({
        id: 88,
        settingsHash: params.settingsHash,
        inputHash: params.inputHash,
      });
      return Promise.resolve(88);
    },
    finalizeRunSuccess: () => Promise.resolve(undefined),
    markRunFailed: () => {
      assert.fail('markRunFailed should not be called');
    },
  };

  const embeddingRepository = {
    listGameEmbeddings: () => Promise.resolve([]),
    upsertGameEmbeddings: () => Promise.resolve(undefined),
  };
  const embeddingClient = {
    generateEmbeddings: () => Promise.resolve([[0.1, 0.2, 0.3]]),
  };

  const service = new RecommendationService(repository as never, baseOptions(), {
    embeddingRepository: embeddingRepository as never,
    embeddingClient,
    nowProvider: () => NOW,
  });

  const first = await service.rebuild({ target: 'BACKLOG', force: true });
  assert.equal(first.status, 'SUCCESS');

  const second = await service.rebuild({ target: 'BACKLOG', force: false });
  assert.deepEqual(second, {
    target: 'BACKLOG',
    runId: 88,
    status: 'SKIPPED',
    reusedRunId: 88,
  });
  assert.equal(createRunCalls, 1);
});

void test('service rebuild marks run failed when embedding vectors are invalid', async () => {
  let markRunFailedCalls = 0;
  const repository = {
    withTargetLock: async (_target: string, callback: (client: object) => Promise<unknown>) => ({
      acquired: true as const,
      value: await callback({}),
    }),
    getLatestRun: () => Promise.resolve(null),
    listNormalizedGames: () => Promise.resolve([sampleGame()]),
    getSetting: () => Promise.resolve(null),
    listRecommendationHistory: () => Promise.resolve(new Map()),
    getLatestSuccessfulRun: () => Promise.resolve(null),
    createRun: () => Promise.resolve(44),
    finalizeRunSuccess: () => {
      assert.fail('finalizeRunSuccess should not be called in failed rebuild');
    },
    markRunFailed: () => {
      markRunFailedCalls += 1;
      return Promise.resolve();
    },
  };
  const embeddingRepository = {
    listGameEmbeddings: () => Promise.resolve([]),
    upsertGameEmbeddings: () => Promise.resolve(undefined),
  };
  const embeddingClient = {
    generateEmbeddings: () => Promise.resolve([[0.1, 0.2]]),
  };

  const service = new RecommendationService(repository as never, baseOptions(), {
    embeddingRepository: embeddingRepository as never,
    embeddingClient,
    nowProvider: () => NOW,
  });

  const result = await service.rebuild({
    target: 'BACKLOG',
    force: true,
  });
  assert.deepEqual(result, {
    target: 'BACKLOG',
    runId: 44,
    status: 'FAILED',
  });
  assert.equal(markRunFailedCalls, 1);
});

void test('service constructor can build default dependencies', () => {
  const service = new RecommendationService({} as never, {
    ...baseOptions(),
    discoveryEnabled: true,
  });
  assert.ok(service);
});

void test('service discovery rebuild refreshes per-source pool and prunes', async () => {
  const upsertDiscoveryCalls: Array<{ source: string; rows: number }> = [];
  const pruneCalls: Array<{ source: string; keepKeys: string[] }> = [];
  const settingsWrites: Array<{ key: string; value: string }> = [];
  const fetchedSources: string[] = [];

  const catalogGame = sampleGame();
  const ratedLibraryGame: NormalizedGameRecord = {
    ...catalogGame,
    igdbGameId: '10',
    platformIgdbId: 6,
    listType: 'collection',
    rating: 4.5,
    status: 'wantToPlay',
    // Its own id is never a seed; 20 is only in the discovery pool, so it is fine.
    similarGameIgdbIds: ['40', '10', '20'],
  };
  const discoveryPopular: NormalizedGameRecord = {
    ...catalogGame,
    igdbGameId: '20',
    platformIgdbId: 6,
    listType: 'discovery',
    discoverySource: 'popular',
    rating: null,
    status: null,
  };
  const discoveryRecent: NormalizedGameRecord = {
    ...catalogGame,
    igdbGameId: '30',
    platformIgdbId: 48,
    listType: 'discovery',
    discoverySource: 'recent',
    rating: null,
    status: null,
  };
  const games = [ratedLibraryGame, discoveryPopular, discoveryRecent];

  const repository = {
    withTargetLock: async (_target: string, callback: (client: object) => Promise<unknown>) => ({
      acquired: true as const,
      value: await callback({}),
    }),
    getLatestRun: () => Promise.resolve(null),
    listNormalizedGames: () => Promise.resolve(games),
    listRecommendationHistory: () => Promise.resolve(new Map()),
    getLatestSuccessfulRun: () => Promise.resolve(null),
    createRun: () => Promise.resolve(55),
    finalizeRunSuccess: () => Promise.resolve(undefined),
    markRunFailed: () => Promise.resolve(),
    getDiscoveryPoolLatestUpdatedAt: () => Promise.resolve(null),
    getSetting: (key: string) => {
      if (key.startsWith('recommendations.discovery.source_last_refreshed.')) {
        return Promise.resolve('1970-01-01T00:00:00.000Z');
      }
      if (key.startsWith('recommendations.discovery.source_hash.')) {
        return Promise.resolve('different-hash');
      }
      return Promise.resolve(null);
    },
    upsertDiscoveryGames: (params: { rows: Array<{ payload: Record<string, unknown> }> }) => {
      const rawSource = params.rows[0]?.payload['discoverySource'];
      const source = typeof rawSource === 'string' ? rawSource : '';
      upsertDiscoveryCalls.push({ source, rows: params.rows.length });
      return Promise.resolve();
    },
    pruneDiscoveryGamesBySource: (params: { source: string; keepKeys: string[] }) => {
      pruneCalls.push({ source: params.source, keepKeys: params.keepKeys });
      return Promise.resolve();
    },
    upsertSetting: (params: { settingKey: string; settingValue: string }) => {
      settingsWrites.push({ key: params.settingKey, value: params.settingValue });
      return Promise.resolve();
    },
  };

  const discoveryClient = {
    fetchDiscoveryCandidatesBySource: (params: {
      source: 'popular' | 'recent';
      poolSize: number;
      preferredPlatformIds: number[];
    }) => {
      fetchedSources.push(
        `${params.source}:${String(params.poolSize)}:${params.preferredPlatformIds.join(',')}`
      );
      const shared = {
        source: params.source,
        sourceScore: params.source === 'popular' ? 0.9 : 0.8,
      } as const;
      return Promise.resolve([
        // Strict-excluded by IGDB game id because collection already has game 10 on another platform.
        { igdbGameId: '10', platformIgdbId: 48, payload: {}, ...shared },
        {
          igdbGameId: params.source === 'popular' ? '21' : '31',
          platformIgdbId: 6,
          payload: {},
          ...shared,
        },
      ]);
    },
    fetchDiscoveryCandidatesByIds: (params: {
      seeds: Array<{ igdbGameId: string; weight: number }>;
      preferredPlatformIds: number[];
    }) => {
      fetchedSources.push(
        `similar:${params.seeds.map((seed) => seed.igdbGameId).join(',')}:${params.preferredPlatformIds.join(',')}`
      );
      return Promise.resolve([
        { igdbGameId: '40', platformIgdbId: 6, payload: {}, source: 'similar', sourceScore: 0.75 },
        // Stored by the popular feed: keeps its popular label.
        { igdbGameId: '20', platformIgdbId: 6, payload: {}, source: 'similar', sourceScore: 0.5 },
      ]);
    },
  };

  const embeddingRepository = {
    listGameEmbeddings: () => Promise.resolve([]),
    upsertGameEmbeddings: () => Promise.resolve(undefined),
  };
  const embeddingClient = {
    generateEmbeddings: () =>
      Promise.resolve(
        games.map((_game, index) => [1 + index * 0.01, 0.5 + index * 0.01, 0.25 + index * 0.01])
      ),
  };

  const service = new RecommendationService(
    repository as never,
    { ...baseOptions(), discoveryEnabled: true },
    {
      embeddingRepository: embeddingRepository as never,
      embeddingClient,
      discoveryClient: discoveryClient as never,
      nowProvider: () => NOW,
    }
  );

  const result = await service.rebuild({ target: 'DISCOVERY', force: false });
  assert.deepEqual(result, {
    target: 'DISCOVERY',
    runId: 55,
    status: 'SUCCESS',
  });
  assert.equal(fetchedSources.length, 3);
  assert.ok(fetchedSources.some((value) => value.startsWith('popular:2000:6')));
  assert.ok(fetchedSources.some((value) => value.startsWith('recent:2000:6')));
  // Seeds come from the liked library game's IGDB list, minus itself.
  assert.ok(fetchedSources.includes('similar:20,40:6'));
  assert.deepEqual(upsertDiscoveryCalls.map((entry) => entry.source).sort(), [
    'popular',
    'recent',
    'similar',
  ]);
  assert.ok(upsertDiscoveryCalls.every((entry) => entry.rows === 1));
  assert.deepEqual(pruneCalls.find((entry) => entry.source === 'similar')?.keepKeys, ['40::6']);
  assert.deepEqual(pruneCalls.map((entry) => entry.source).sort(), [
    'popular',
    'recent',
    'similar',
  ]);
  assert.ok(
    settingsWrites.some(
      (entry) =>
        entry.key === 'recommendations.discovery.similar_seed_hash' && entry.value.length > 0
    )
  );
  assert.ok(
    settingsWrites.some(
      (entry) =>
        entry.key === 'recommendations.discovery.source_hash.popular' && entry.value.length > 0
    )
  );
  assert.ok(
    settingsWrites.some(
      (entry) => entry.key === 'recommendations.discovery.source_last_refreshed.recent'
    )
  );
});

void test('service discovery rebuild skips source refresh when markers are fresh', async () => {
  let discoveryFetchCalls = 0;
  let similarFetchCalls = 0;
  const similarKeepKeys: string[][] = [];
  const settings = new Map<string, string>();
  const games: NormalizedGameRecord[] = [
    {
      ...sampleGame(),
      igdbGameId: '11',
      platformIgdbId: 6,
      listType: 'collection',
      rating: 4.5,
      status: null,
      similarGameIgdbIds: ['50'],
    },
    {
      ...sampleGame(),
      igdbGameId: '22',
      platformIgdbId: 6,
      listType: 'discovery',
      discoverySource: 'popular',
      rating: null,
      status: null,
    },
  ];

  const repository = {
    withTargetLock: async (_target: string, callback: (client: object) => Promise<unknown>) => ({
      acquired: true as const,
      value: await callback({}),
    }),
    getLatestRun: () => Promise.resolve(null),
    listNormalizedGames: () => Promise.resolve(games),
    listRecommendationHistory: () => Promise.resolve(new Map()),
    getLatestSuccessfulRun: () => Promise.resolve(null),
    createRun: () => Promise.resolve(56),
    finalizeRunSuccess: () => Promise.resolve(undefined),
    markRunFailed: () => Promise.resolve(),
    getDiscoveryPoolLatestUpdatedAt: () => Promise.resolve(null),
    getSetting: (key: string) => {
      if (key.startsWith('recommendations.discovery.source_last_refreshed.')) {
        return Promise.resolve(new Date(NOW).toISOString());
      }
      return Promise.resolve(settings.get(key) ?? null);
    },
    upsertDiscoveryGames: () => Promise.resolve(),
    pruneDiscoveryGamesBySource: (params: { source: string; keepKeys: string[] }) => {
      assert.equal(params.source, 'similar');
      similarKeepKeys.push(params.keepKeys);
      return Promise.resolve();
    },
    upsertSetting: (params: { settingKey: string; settingValue: string }) => {
      settings.set(params.settingKey, params.settingValue);
      return Promise.resolve();
    },
  };
  const discoveryClient = {
    fetchDiscoveryCandidatesBySource: () => {
      discoveryFetchCalls += 1;
      return Promise.resolve([]);
    },
    fetchDiscoveryCandidatesByIds: () => {
      similarFetchCalls += 1;
      return Promise.resolve([
        { igdbGameId: '50', platformIgdbId: 6, payload: {}, source: 'similar', sourceScore: 1 },
        // Already stored by the popular feed, which is not refreshed here.
        { igdbGameId: '22', platformIgdbId: 6, payload: {}, source: 'similar', sourceScore: 1 },
      ]);
    },
  };
  const embeddingRepository = {
    listGameEmbeddings: () => Promise.resolve([]),
    upsertGameEmbeddings: () => Promise.resolve(undefined),
  };
  const embeddingClient = {
    generateEmbeddings: () =>
      Promise.resolve(games.map((_game, index) => [0.1 + index * 0.01, 0.2, 0.3])),
  };

  const service = new RecommendationService(
    repository as never,
    { ...baseOptions(), discoveryEnabled: true },
    {
      embeddingRepository: embeddingRepository as never,
      embeddingClient,
      discoveryClient: discoveryClient as never,
      nowProvider: () => NOW,
    }
  );

  const result = await service.rebuild({ target: 'DISCOVERY', force: false });
  assert.equal(result.status, 'SUCCESS');
  assert.equal(discoveryFetchCalls, 0);
  // No seed hash stored yet, so the similar source refreshes once.
  assert.equal(similarFetchCalls, 1);

  // Seeds unchanged and markers fresh: nothing refetches.
  await service.rebuild({ target: 'DISCOVERY', force: false });
  assert.equal(similarFetchCalls, 1);

  // A liked game's IGDB list changes: the seeds change, so only similar refetches.
  games[0] = { ...games[0], similarGameIgdbIds: ['50', '51'] };
  await service.rebuild({ target: 'DISCOVERY', force: false });
  assert.equal(similarFetchCalls, 2);
  assert.equal(discoveryFetchCalls, 0);
  // Written on both refreshes, even though the second fetch is unchanged.
  assert.deepEqual(similarKeepKeys, [['50::6'], ['50::6']]);
});

void test('service rebuild records only the first page and decays old repeat history', async () => {
  const games: NormalizedGameRecord[] = Array.from({ length: 30 }, (_, index) => ({
    ...sampleGame(),
    igdbGameId: `g${String(index)}`,
    title: `Game ${String(index).padStart(2, '0')}`,
    rating: null,
    genres: [`Genre ${String(index)}`],
    franchises: [],
    collections: [],
  }));
  let finalized:
    | {
        historyUpdates: Array<{ igdbGameId: string }>;
        recommendationsByMode: Record<RecommendationRuntimeMode, RankedRecommendationItem[]>;
      }
    | undefined;
  const repository = {
    withTargetLock: async (_target: string, callback: (client: object) => Promise<unknown>) => ({
      acquired: true as const,
      value: await callback({}),
    }),
    getLatestRun: () => Promise.resolve(null),
    listNormalizedGames: () => Promise.resolve(games),
    getSetting: () => Promise.resolve(null),
    listRecommendationHistory: () =>
      Promise.resolve(
        new Map([
          ['g0::6', { recommendationCount: 5, lastRecommendedAt: new Date(NOW).toISOString() }],
          [
            'g1::6',
            {
              recommendationCount: 5,
              lastRecommendedAt: new Date(NOW - 21 * 24 * 60 * 60 * 1000).toISOString(),
            },
          ],
        ])
      ),
    getLatestSuccessfulRun: () => Promise.resolve(null),
    createRun: () => Promise.resolve(91),
    finalizeRunSuccess: (params: NonNullable<typeof finalized>) => {
      finalized = params;
      return Promise.resolve(undefined);
    },
    markRunFailed: () => {
      assert.fail('markRunFailed should not be called');
    },
  };
  const service = new RecommendationService(repository as never, baseOptions(), {
    embeddingRepository: {
      listGameEmbeddings: () => Promise.resolve([]),
      upsertGameEmbeddings: () => Promise.resolve(undefined),
    } as never,
    embeddingClient: {
      generateEmbeddings: (input: string[]) =>
        Promise.resolve(input.map((_, index) => [1, index / 100, 0.5])),
    },
    nowProvider: () => NOW,
  });

  const result = await service.rebuild({ target: 'BACKLOG', force: true });

  assert.equal(result.status, 'SUCCESS');
  assert.ok(finalized);
  // 30 recommendations per mode, but only what the lanes show (laneLimit 20;
  // every lane holds the same top 20 here) is recorded for each runtime mode.
  assert.equal(finalized.recommendationsByMode.NEUTRAL.length, 30);
  assert.equal(finalized.historyUpdates.length, 20 * 3);

  const penaltyOf = (id: string): number | undefined =>
    finalized?.recommendationsByMode.NEUTRAL.find((item) => item.igdbGameId === id)?.scoreComponents
      .repeatPenalty;
  assert.equal(penaltyOf('g0'), -1);
  // Three half-lives later: 5 × 0.125 = 0.625 recommendations × 0.2 step.
  assert.equal(penaltyOf('g1'), -0.125);
  assert.equal(penaltyOf('g2'), 0);
});

void test('service rebuild fades repeat history by rebuild intervals, not days', async () => {
  const games: NormalizedGameRecord[] = Array.from({ length: 30 }, (_, index) => ({
    ...sampleGame(),
    igdbGameId: `g${String(index)}`,
    title: `Game ${String(index).padStart(2, '0')}`,
    rating: null,
    genres: [`Genre ${String(index)}`],
    franchises: [],
    collections: [],
  }));
  let finalized:
    | {
        historyUpdates: Array<{ igdbGameId: string }>;
        repeatHistory?: { halfLifeHours: number; minIncrementHours: number };
        recommendationsByMode: Record<RecommendationRuntimeMode, RankedRecommendationItem[]>;
      }
    | undefined;
  const repository = {
    withTargetLock: async (_target: string, callback: (client: object) => Promise<unknown>) => ({
      acquired: true as const,
      value: await callback({}),
    }),
    getLatestRun: () => Promise.resolve(null),
    listNormalizedGames: () => Promise.resolve(games),
    getSetting: () => Promise.resolve(null),
    listRecommendationHistory: () =>
      Promise.resolve(
        new Map([
          ['g0::6', { recommendationCount: 5, lastRecommendedAt: new Date(NOW).toISOString() }],
          [
            'g1::6',
            {
              recommendationCount: 5,
              lastRecommendedAt: new Date(NOW - 21 * 24 * 60 * 60 * 1000).toISOString(),
            },
          ],
        ])
      ),
    getLatestSuccessfulRun: () => Promise.resolve(null),
    createRun: () => Promise.resolve(91),
    finalizeRunSuccess: (params: NonNullable<typeof finalized>) => {
      finalized = params;
      return Promise.resolve(undefined);
    },
    markRunFailed: () => {
      assert.fail('markRunFailed should not be called');
    },
  };
  const service = new RecommendationService(
    repository as never,
    { ...baseOptions(), staleHours: 168 },
    {
      embeddingRepository: {
        listGameEmbeddings: () => Promise.resolve([]),
        upsertGameEmbeddings: () => Promise.resolve(undefined),
      } as never,
      embeddingClient: {
        generateEmbeddings: (input: string[]) =>
          Promise.resolve(input.map((_, index) => [1, index / 100, 0.5])),
      },
      nowProvider: () => NOW,
    }
  );

  const result = await service.rebuild({ target: 'BACKLOG', force: true });

  assert.equal(result.status, 'SUCCESS');
  assert.ok(finalized);
  // 30 recommendations per mode, but only what the lanes show (laneLimit 20;
  // every lane holds the same top 20 here) is recorded for each runtime mode.
  assert.equal(finalized.recommendationsByMode.NEUTRAL.length, 30);
  assert.equal(finalized.historyUpdates.length, 20 * 3);

  const penaltyOf = (id: string): number | undefined =>
    finalized?.recommendationsByMode.NEUTRAL.find((item) => item.igdbGameId === id)?.scoreComponents
      .repeatPenalty;
  assert.equal(penaltyOf('g0'), -1);
  // Weekly rebuilds: 21 days is three intervals, under half a half-life.
  // 5 x 0.5^(21 / 49) recommendations x 0.2 step.
  assert.equal(penaltyOf('g1'), Math.round(-5 * Math.pow(0.5, 21 / 49) * 0.2 * 10000) / 10000);
  assert.equal(penaltyOf('g2'), 0);
  assert.deepEqual(finalized.repeatHistory, { halfLifeHours: 7 * 168, minIncrementHours: 140 });
});
