import assert from 'node:assert/strict';
import test from 'node:test';
import { RecommendationService, RecommendationServiceOptions } from './service.js';
import { DiscoveryIgdbClient } from './discovery-igdb-client.js';
import { RECOMMENDATION_SCORING_DEFAULTS } from './scoring-defaults.js';
import { normalizeDbGameRow } from './normalize.js';
import {
  DiscoverySource,
  NormalizedGameRecord,
  RankedRecommendationItem,
  RecommendationLaneCollection,
} from './types.js';

const HOUR = 60 * 60 * 1000;
type Candidate = Awaited<ReturnType<DiscoveryIgdbClient['fetchDiscoveryCandidatesByIds']>>[number];
interface StoredRow {
  igdb_game_id: string;
  platform_igdb_id: number;
  payload: Record<string, unknown>;
}

/** Keeps rows, labels, prunes and settings like the real tables do. */
function createHarness() {
  const rows = new Map<string, StoredRow>();
  const settings = new Map<string, string>();
  const extra: Record<string, Record<string, unknown>> = {};
  const feeds: Record<DiscoverySource, string[]> = { popular: [], recent: [], similar: [] };
  const state = {
    now: Date.UTC(2026, 11, 1),
    similarFetches: 0,
    similarError: '',
    reverse: false,
    enrichmentJobs: 0,
  };
  let finalized: {
    lanesByMode: Record<'NEUTRAL', RecommendationLaneCollection>;
    recommendationsByMode: Record<'NEUTRAL', RankedRecommendationItem[]>;
  } | null = null;
  const key = (id: string, platform: number): string => `${id}::${String(platform)}`;
  const addLibrary = (id: string, rating: number, similarGameIgdbIds: string[]): void => {
    rows.set(key(id, 6), {
      igdb_game_id: id,
      platform_igdb_id: 6,
      payload: {
        listType: 'collection',
        title: id,
        status: 'completed',
        rating,
        similarGameIgdbIds,
      },
    });
  };
  const candidates = (source: DiscoverySource): Candidate[] =>
    feeds[source].map((entry) => {
      const [id, platform] = entry.split('::');
      return {
        igdbGameId: id,
        platformIgdbId: Number(platform),
        payload: { title: id, ...extra[id] },
        source,
        sourceScore: 1,
      };
    });
  const repository = {
    withTargetLock: async (_target: string, callback: (client: object) => Promise<unknown>) => ({
      acquired: true as const,
      value: await callback({}),
    }),
    getLatestRun: () => Promise.resolve(null),
    getLatestSuccessfulRun: () => Promise.resolve(null),
    listRecommendationHistory: () => Promise.resolve(new Map()),
    createRun: () => Promise.resolve(1),
    finalizeRunSuccess: (params: typeof finalized) => {
      finalized = params;
      return Promise.resolve();
    },
    markRunFailed: () => Promise.resolve(),
    listNormalizedGames: () => {
      const stored = [...rows.values()]
        .map((row) => normalizeDbGameRow(row))
        .filter((game): game is NormalizedGameRecord => game !== null);
      return Promise.resolve(state.reverse ? stored.reverse() : stored);
    },
    getDiscoveryPoolLatestUpdatedAt: () => Promise.resolve(null),
    enqueueDiscoveryEnrichmentAfterPoolChange: () => {
      state.enrichmentJobs += 1;
      return Promise.resolve({ jobId: state.enrichmentJobs, deduped: false });
    },
    getSetting: (settingKey: string) => Promise.resolve(settings.get(settingKey) ?? null),
    upsertSetting: (params: { settingKey: string; settingValue: string }) => {
      settings.set(params.settingKey, params.settingValue);
      return Promise.resolve();
    },
    upsertDiscoveryGames: (params: {
      rows: Array<{ igdbGameId: string; platformIgdbId: number; payload: Record<string, unknown> }>;
    }) => {
      for (const row of params.rows) {
        const rowKey = key(row.igdbGameId, row.platformIgdbId);
        const existing = rows.get(rowKey);
        const listType = existing?.payload['listType'];
        if (!existing || listType === 'discovery' || listType === undefined) {
          const sources = new Set([
            ...((existing?.payload['discoverySources'] as string[] | undefined) ?? []),
            ...((row.payload['discoverySources'] as string[] | undefined) ?? []),
          ]);
          rows.set(rowKey, {
            igdb_game_id: row.igdbGameId,
            platform_igdb_id: row.platformIgdbId,
            payload: { ...row.payload, discoverySources: [...sources].sort() },
          });
        }
      }
      return Promise.resolve();
    },
    pruneDiscoveryGamesBySource: (params: { source: DiscoverySource; keepKeys: string[] }) => {
      for (const [rowKey, row] of rows) {
        const sources = (row.payload['discoverySources'] as string[] | undefined) ?? [];
        if (!sources.includes(params.source) || params.keepKeys.includes(rowKey)) {
          continue;
        }
        const remaining = sources.filter((source) => source !== params.source);
        if (remaining.length === 0) {
          rows.delete(rowKey);
        } else {
          row.payload = {
            ...row.payload,
            discoverySources: remaining,
            discoverySource: remaining[0],
          };
        }
      }
      return Promise.resolve();
    },
  };
  const discoveryClient = {
    fetchDiscoveryCandidatesBySource: (params: { source: 'popular' | 'recent' }) =>
      Promise.resolve(candidates(params.source)),
    fetchDiscoveryCandidatesByIds: () => {
      state.similarFetches += 1;
      return state.similarError
        ? Promise.reject(new Error(state.similarError))
        : Promise.resolve(candidates('similar'));
    },
  };
  const options = {
    ...RECOMMENDATION_SCORING_DEFAULTS,
    topLimit: 50,
    laneLimit: 10,
    similarityK: 5,
    staleHours: 24,
    failureBackoffMinutes: 60,
    embeddingModel: 'test',
    embeddingDimensions: 3,
    embeddingBatchSize: 32,
    runtimeModeDefault: 'NEUTRAL',
    keywordsStructuredMax: 100,
    keywordsEmbeddingMax: 40,
    keywordsGlobalMaxRatio: 0.7,
    keywordsStructuredMaxRatio: 0.3,
    keywordsMinLibraryCount: 3,
    similarityThemeWeight: 0.35,
    similarityGenreWeight: 0.25,
    similaritySeriesWeight: 0.2,
    similarityDeveloperWeight: 0.1,
    similarityPublisherWeight: 0.05,
    similarityKeywordWeight: 0.05,
    discoveryEnabled: true,
    discoveryPoolSize: 100,
    discoveryRefreshHours: 24,
    discoveryPopularRefreshHours: 24,
    discoveryRecentRefreshHours: 6,
    discoveryIgdbRequestTimeoutMs: 1000,
    discoveryIgdbMaxRequestsPerSecond: 1,
  } as unknown as RecommendationServiceOptions;
  const service = new RecommendationService(repository as never, options, {
    embeddingRepository: {
      listGameEmbeddings: () => Promise.resolve([]),
      upsertGameEmbeddings: () => Promise.resolve(),
    } as never,
    embeddingClient: {
      generateEmbeddings: (input: string[]) => Promise.resolve(input.map((_, i) => [1, i, 0.5])),
    },
    discoveryClient: discoveryClient as never,
    nowProvider: () => state.now,
  });
  const run = async (
    advanceHours = 0,
    target: 'DISCOVERY' | 'WISHLIST' = 'DISCOVERY'
  ): Promise<string> => {
    state.now += advanceHours * HOUR;
    return (await service.rebuild({ target, force: false })).status;
  };
  const pool = (): Record<string, unknown> => {
    const labels: Record<string, unknown> = {};
    for (const [rowKey, row] of rows) {
      if (row.payload['listType'] === 'discovery') {
        labels[rowKey] = row.payload['discoverySource'];
      }
    }
    return labels;
  };

  addLibrary('1', 5, ['100', '200']);
  const result = () => {
    assert.ok(finalized);
    return finalized;
  };

  return { feeds, state, settings, rows, addLibrary, run, pool, options, extra, result };
}

void test('a similar game comes back after a feed relabeled and then dropped it', async () => {
  const h = createHarness();
  h.feeds.similar = ['100::6'];
  await h.run();
  assert.deepEqual(h.pool(), { '100::6': 'similar' });

  h.feeds.recent = ['100::6'];
  await h.run(7);
  assert.deepEqual(h.pool(), { '100::6': 'recent' });

  h.feeds.recent = [];
  await h.run(7);
  assert.deepEqual(h.pool(), { '100::6': 'similar' });
});

void test('a similar refresh restores its rows even when the fetch is unchanged', async () => {
  const h = createHarness();
  h.feeds.similar = ['100::6'];
  await h.run();
  h.rows.delete('100::6');

  await h.run(25);
  assert.deepEqual(h.pool(), { '100::6': 'similar' });
});

void test('a game a feed fetched but does not store stays in the similar source', async () => {
  const h = createHarness();
  h.feeds.popular = ['100::6'];
  h.feeds.similar = ['100::6'];
  await h.run();
  assert.deepEqual(h.pool(), { '100::6': 'popular' });

  // Lost since; popular's unchanged hash means the feed will not store it again.
  h.rows.delete('100::6');
  await h.run(25);
  assert.deepEqual(h.pool(), { '100::6': 'similar' });
  await h.run(25);
  assert.deepEqual(h.pool(), { '100::6': 'similar' });
});

void test('a game held by a feed is not stored again on another platform', async () => {
  const h = createHarness();
  h.feeds.similar = ['100::130', '200::6'];
  await h.run();
  assert.deepEqual(h.pool(), { '100::130': 'similar', '200::6': 'similar' });

  // Only the recent feed is due, but the overlap is resolved in the same run.
  h.feeds.recent = ['100::6'];
  await h.run(7);
  assert.deepEqual(h.pool(), { '100::6': 'recent', '200::6': 'similar' });
});

void test('a failed similar fetch keeps its rows, ranks the pool and retries', async (t) => {
  const warn = t.mock.method(console, 'warn', () => undefined);
  const h = createHarness();
  h.feeds.similar = ['100::6'];
  await h.run();

  h.state.similarError = 'IGDB timed out';
  h.addLibrary('2', 5, ['300']);
  assert.equal(await h.run(1), 'SUCCESS');
  assert.deepEqual(h.pool(), { '100::6': 'similar' });
  assert.equal(warn.mock.callCount(), 1);

  h.state.similarError = '';
  h.feeds.similar = ['100::6', '300::6'];
  assert.equal(await h.run(1), 'SUCCESS');
  assert.deepEqual(h.pool(), { '100::6': 'similar', '300::6': 'similar' });
});

void test('a failed fetch after a feed rewrite is retried on the next rebuild', async (t) => {
  t.mock.method(console, 'warn', () => undefined);
  const h = createHarness();
  h.feeds.similar = ['100::130'];
  await h.run();

  h.feeds.recent = ['100::6'];
  h.state.similarError = 'throttled';
  await h.run(7);
  h.state.similarError = '';
  await h.run(1);
  assert.deepEqual(h.pool(), { '100::6': 'recent' });
});

void test('a new rating or a different row order alone does not refetch', async () => {
  const h = createHarness();
  h.addLibrary('2', 4.5, ['100']);
  h.addLibrary('3', 4, ['200']);
  await h.run();
  assert.equal(h.state.similarFetches, 1);

  // Shifts the mean-centered neutral point, so every weight changes.
  h.addLibrary('4', 1, []);
  await h.run(1);
  h.state.reverse = true;
  await h.run(1);
  assert.equal(h.state.similarFetches, 1);

  h.addLibrary('5', 5, ['300']);
  await h.run(1);
  assert.equal(h.state.similarFetches, 2);
});

void test('ranked lanes keep the feeds when similar games win the whole top list', async () => {
  const h = createHarness();
  h.options.topLimit = 6;
  h.options.laneLimit = 10;
  // Keep the default link weight: tuning on so few ratings would zero it.
  h.options.tuningMinRated = 99;
  // Every similar game is linked to three loved games, so all outrank the feeds.
  const similar = Array.from({ length: 8 }, (_, index) => String(500 + index));
  for (const id of ['1', '2', '3', '4', '5']) {
    h.addLibrary(id, 5, similar);
  }
  h.addLibrary('6', 1, []);
  h.addLibrary('7', 2, []);
  h.addLibrary('8', 3, []);
  h.feeds.similar = similar.map((id) => `${id}::6`);
  h.feeds.popular = ['601::6', '601::48', '602::6', '603::6'];
  h.feeds.recent = ['701::6', '702::6', '703::6'];
  await h.run();

  const { lanesByMode, recommendationsByMode } = h.result();
  const ids = (lane: RankedRecommendationItem[]): string[] => lane.map((item) => item.igdbGameId);
  // The combined list is all similar, as it was in production.
  assert.ok(ids(recommendationsByMode.NEUTRAL).every((id) => id.startsWith('5')));

  const { blended, popular, recent } = lanesByMode.NEUTRAL;
  assert.deepEqual(ids(popular).slice(0, 3).sort(), ['601', '602', '603']);
  assert.deepEqual(ids(recent).slice(0, 3).sort(), ['701', '702', '703']);
  // Similar games only appear once both feeds (six games) have run out.
  for (const lane of [popular, recent]) {
    assert.ok(
      ids(lane)
        .slice(0, 6)
        .every((id) => !id.startsWith('5'))
    );
  }
  assert.equal(
    ids(blended)
      .slice(0, 5)
      .filter((id) => id.startsWith('5')).length,
    1
  );
});

void test('a similar game with one link to a liked game gets no link boost', async () => {
  const h = createHarness();
  for (const [id, rating] of [
    ['1', 5],
    ['2', 5],
    ['3', 4],
    ['4', 2],
    ['5', 1],
  ] as const) {
    h.addLibrary(id, rating, { '1': ['500', '501', '600'], '2': ['501'] }[id as string] ?? []);
  }
  h.feeds.similar = ['500::6', '501::6'];
  h.feeds.popular = ['600::6'];
  await h.run();

  const boost = new Map(
    h
      .result()
      .recommendationsByMode.NEUTRAL.map((item) => [
        item.igdbGameId,
        item.scoreComponents.igdbSimilar,
      ])
  );
  assert.equal(boost.get('500'), 0);
  assert.ok((boost.get('501') ?? 0) > 0);
  // A feed game was not chosen for its link, so the same single link counts.
  assert.ok((boost.get('600') ?? 0) > 0);
});

void test('ranked lanes hold back the third game of a series, whatever the spelling', async () => {
  const h = createHarness();
  h.options.diversityPenaltyWeight = 0;
  h.options.explorationWeight = 0;
  h.options.semanticWeight = 0;
  // Many distinct themes keep the shared-tag penalty small, and critic scores
  // put every Duel game above 604, so only the series limit can move 604 up.
  const duel = (id: string, series: Record<string, string[]>): void => {
    h.extra[id] = {
      ...series,
      themes: Array.from({ length: 30 }, (_, index) => `${id} theme ${String(index)}`),
      reviewScore: 95,
    };
  };
  duel('601', { franchises: ['Duel'] });
  duel('602', { franchises: [' DUEL '] });
  duel('603', { franchises: ['duel'], collections: ['Other'] });
  h.extra['604'] = { reviewScore: 40 };
  duel('605', { collections: ['Saga'] });
  duel('606', { collections: ['SAGA'] });
  duel('607', { collections: ['saga'] });
  h.feeds.popular = ['601::6', '602::6', '603::6', '604::6', '605::6', '606::6', '607::6'];
  await h.run();

  const { lanesByMode, recommendationsByMode } = h.result();
  const ids = (lane: RankedRecommendationItem[]): string[] => lane.map((item) => item.igdbGameId);
  assert.equal(ids(recommendationsByMode.NEUTRAL).at(-1), '604');
  for (const lane of [lanesByMode.NEUTRAL.popular, lanesByMode.NEUTRAL.blended]) {
    const beforePlain = ids(lane).slice(0, ids(lane).indexOf('604'));
    assert.equal(beforePlain.length, 4);
    assert.equal(beforePlain.filter((id) => ['601', '602', '603'].includes(id)).length, 2);
    assert.equal(ids(lane).length, 7);
  }
});

void test('a leftover similar row does not cost a list game its link boost', async () => {
  const h = createHarness();
  for (const [id, rating] of [
    ['1', 5],
    ['2', 5],
    ['3', 4],
    ['4', 2],
    ['5', 1],
  ] as const) {
    h.addLibrary(id, rating, id === '1' ? ['500'] : []);
  }
  h.rows.set('500::48', {
    igdb_game_id: '500',
    platform_igdb_id: 48,
    payload: { listType: 'wishlist', title: '500' },
  });
  const boost = async (): Promise<number | undefined> => {
    await h.run(0, 'WISHLIST');
    return h.result().recommendationsByMode.NEUTRAL.find((item) => item.igdbGameId === '500')
      ?.scoreComponents.igdbSimilar;
  };
  const before = await boost();
  h.rows.set('500::6', {
    igdb_game_id: '500',
    platform_igdb_id: 6,
    payload: { listType: 'discovery', discoverySource: 'similar', title: '500' },
  });

  assert.ok((before ?? 0) > 0);
  assert.equal(await boost(), before);
});

void test("lanes use a game's best platform row and rank each game once", async () => {
  const h = createHarness();
  // Fake embeddings score by position, so leave them out of it.
  h.options.semanticWeight = 0;
  h.options.explorationWeight = 0;
  h.feeds.popular = ['601::6', '601::48', '602::6'];
  await h.run();
  // Critic data on one platform only: that row must represent the game.
  const row = h.rows.get('601::48');
  assert.ok(row);
  row.payload['reviewScore'] = 95;
  await h.run(1);

  const popular = h.result().lanesByMode.NEUTRAL.popular;
  assert.deepEqual(popular.map((item) => item.igdbGameId).sort(), ['601', '602']);
  assert.equal(popular.find((item) => item.igdbGameId === '601')?.platformIgdbId, 48);
});

void test('Blended does not penalize feed games for resembling similar games', async () => {
  const h = createHarness();
  // Fake embeddings score by position, so leave them out of it.
  h.options.semanticWeight = 0;
  h.options.explorationWeight = 0;
  h.feeds.popular = ['601::6'];
  h.feeds.similar = ['501::6', '502::6'];
  for (const id of ['501', '502', '601']) {
    h.extra[id] = { genres: ['Puzzle'], themes: ['Cozy'], reviewScore: id === '601' ? 20 : 95 };
  }
  await h.run();

  const { lanesByMode, recommendationsByMode } = h.result();
  const components = (items: RankedRecommendationItem[]) =>
    items.find((item) => item.igdbGameId === '601')?.scoreComponents;
  assert.ok((components(recommendationsByMode.NEUTRAL)?.novelty ?? 0) < 0);
  assert.equal(Math.abs(components(lanesByMode.NEUTRAL.blended)?.novelty ?? 1), 0);
});

void test('platform copies of one game do not crowd other games out of a feed ranking', async () => {
  const h = createHarness();
  h.options.semanticWeight = 0;
  h.options.explorationWeight = 0;
  h.options.diversityPenaltyWeight = 0;
  h.options.topLimit = 2;
  // More copies than the row limit (topLimit + 25), all outscoring 602.
  h.feeds.popular = Array.from({ length: 40 }, (_, index) => `601::${String(index + 1)}`);
  h.feeds.popular.push('602::6');
  h.extra['601'] = { reviewScore: 95 };
  await h.run();

  const popular = h.result().lanesByMode.NEUTRAL.popular.map((item) => item.igdbGameId);
  assert.deepEqual(popular, ['601', '602']);
});

void test('a game stored by both feeds on different platforms competes in both lanes', async () => {
  const h = createHarness();
  h.options.semanticWeight = 0;
  h.options.explorationWeight = 0;
  h.options.laneLimit = 1;
  h.extra['601'] = { reviewScore: 60 };
  h.extra['602'] = { reviewScore: 95 };
  h.feeds.popular = ['601::6', '602::6'];
  h.feeds.recent = ['601::48'];
  await h.run();

  const { popular, recent } = h.result().lanesByMode.NEUTRAL;
  assert.deepEqual(
    popular.map((item) => item.igdbGameId),
    ['602']
  );
  // Each lane shows the game once, on its best-scoring platform row.
  assert.deepEqual(
    recent.map((item) => item.igdbGameId),
    ['601']
  );
});

void test('a game both feeds return on the same platform is in both feed lanes', async () => {
  const h = createHarness();
  h.options.laneLimit = 1;
  h.feeds.popular = ['601::6'];
  h.feeds.recent = ['601::6', '701::6'];
  await h.run();

  assert.deepEqual(h.rows.get('601::6')?.payload['discoverySources'], ['popular', 'recent']);
  const { popular, recent } = h.result().lanesByMode.NEUTRAL;
  assert.deepEqual(
    popular.map((item) => item.igdbGameId),
    ['601']
  );
  assert.ok(recent.length === 1 && ['601', '701'].includes(recent[0].igdbGameId));

  // Recent drops it; it stays a popular game.
  h.feeds.recent = ['701::6'];
  await h.run(49);
  assert.deepEqual(h.rows.get('601::6')?.payload['discoverySources'], ['popular']);
});

void test('a pool change queues enrichment instead of looking games up inside the rebuild', async () => {
  const h = createHarness();
  h.feeds.popular = ['601::6'];
  await h.run();
  assert.equal(h.state.enrichmentJobs, 1);

  // Nothing due and nothing changed: no job.
  await h.run(1);
  assert.equal(h.state.enrichmentJobs, 1);

  // Recent is due (48 h in production, 6 h here) and returns a new game.
  h.feeds.recent = ['701::6'];
  await h.run(7);
  assert.equal(h.state.enrichmentJobs, 2);
});
