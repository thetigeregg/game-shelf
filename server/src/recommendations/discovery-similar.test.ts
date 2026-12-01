import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSimilarDiscoverySeeds, SIMILAR_DISCOVERY_MAX_IDS } from './discovery-similar.js';
import { buildTasteSignalModel, DEFAULT_TASTE_SIGNAL_MODEL } from './signal.js';
import { NormalizedGameRecord } from './types.js';

function game(
  igdbGameId: string,
  overrides: Partial<NormalizedGameRecord> = {}
): NormalizedGameRecord {
  return {
    igdbGameId,
    platformIgdbId: 6,
    title: `Game ${igdbGameId}`,
    listType: 'collection',
    status: null,
    rating: null,
    similarGameIgdbIds: [],
    ...overrides,
  } as NormalizedGameRecord;
}

void test('seeds weight IGDB-similar games by the liked games that list them', () => {
  const seeds = buildSimilarDiscoverySeeds({
    games: [
      game('a', { rating: 5, similarGameIgdbIds: ['100', '200', 'a'] }),
      game('b', { rating: 4, similarGameIgdbIds: ['100', '300'] }),
      // Disliked and neutral games never seed.
      game('c', { rating: 1, similarGameIgdbIds: ['400'] }),
      game('d', { rating: 3, similarGameIgdbIds: ['500'] }),
      // Only library games seed.
      game('e', { listType: 'wishlist', rating: 5, similarGameIgdbIds: ['600'] }),
      game('f', { listType: 'discovery', similarGameIgdbIds: ['700'] }),
    ],
    signalModel: DEFAULT_TASTE_SIGNAL_MODEL,
    excludedGameIds: new Set(['300']),
  });

  assert.equal(SIMILAR_DISCOVERY_MAX_IDS, 250);
  // 100: 5★ (1) + 4★ (0.5); 200: 5★ only; 300 is owned; a game never seeds itself.
  assert.deepEqual(seeds, [
    { igdbGameId: '100', weight: 1.5 },
    { igdbGameId: '200', weight: 1 },
  ]);
});

void test('platform copies average, ties order by id, and the list is capped', () => {
  const games = [
    // Rated 5 and 3 on two platforms: one liked game with signal 0.5.
    game('a', { rating: 5, similarGameIgdbIds: ['20', '3'] }),
    game('a', { platformIgdbId: 48, rating: 3, similarGameIgdbIds: ['100'] }),
  ];

  assert.deepEqual(
    buildSimilarDiscoverySeeds({
      games,
      signalModel: DEFAULT_TASTE_SIGNAL_MODEL,
      excludedGameIds: new Set(),
    }),
    [
      { igdbGameId: '3', weight: 0.5 },
      { igdbGameId: '20', weight: 0.5 },
      { igdbGameId: '100', weight: 0.5 },
    ]
  );
  assert.deepEqual(
    buildSimilarDiscoverySeeds({
      games,
      signalModel: DEFAULT_TASTE_SIGNAL_MODEL,
      excludedGameIds: new Set(),
      maxIds: 1,
    }).map((seed) => seed.igdbGameId),
    ['3']
  );
});

void test('replayed games seed through status signals', () => {
  const games = [game('a', { status: 'replay', similarGameIgdbIds: ['10'] })];

  assert.deepEqual(
    buildSimilarDiscoverySeeds({
      games,
      signalModel: DEFAULT_TASTE_SIGNAL_MODEL,
      excludedGameIds: new Set(),
    }),
    []
  );
  assert.deepEqual(
    buildSimilarDiscoverySeeds({
      games,
      signalModel: buildTasteSignalModel(games, {
        ratingMeanCenterWeight: 0,
        statusSignalWeight: 1,
      }),
      excludedGameIds: new Set(),
    }),
    [{ igdbGameId: '10', weight: 0.75 }]
  );
});

void test('weights do not depend on row order', () => {
  // 0.1 + 0.2 + 0.3 and 0.3 + 0.2 + 0.1 differ in floating point.
  const signals: Record<string, number> = { '1': 0.1, '2': 0.2, '3': 0.3 };
  const games = Object.keys(signals).map((id) => game(id, { similarGameIgdbIds: ['10'] }));
  const seedsFor = (ordered: NormalizedGameRecord[]) =>
    buildSimilarDiscoverySeeds({
      games: ordered,
      signalModel: { center: 3, signalOf: (entry) => signals[entry.igdbGameId] },
      excludedGameIds: new Set(),
    });

  assert.deepEqual(seedsFor(games), [{ igdbGameId: '10', weight: 0.6 }]);
  assert.deepEqual(seedsFor([...games].reverse()), [{ igdbGameId: '10', weight: 0.6 }]);
});
