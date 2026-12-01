import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDiscoveryRecommendationLanes } from './discovery-lanes.js';
import { RankedRecommendationItem } from './types.js';

/** Ids start with their source: p1 is popular, r1 recent, s1 similar, x1 has none. */
function items(prefix: string, count: number, score: number): RankedRecommendationItem[] {
  return Array.from({ length: count }, (_, index) => ({
    igdbGameId: `${prefix}${String(index + 1)}`,
    platformIgdbId: 6,
    scoreTotal: score - index / 1000,
  })) as RankedRecommendationItem[];
}

function build(params: {
  similar?: RankedRecommendationItem[];
  popular?: RankedRecommendationItem[];
  recent?: RankedRecommendationItem[];
  other?: RankedRecommendationItem[];
  laneLimit: number;
  series?: Record<string, string[]>;
}) {
  const { popular = [], recent = [], other = [], similar = [] } = params;
  const lanes = buildDiscoveryRecommendationLanes({
    feedItems: [...popular, ...recent, ...other].sort((a, b) => b.scoreTotal - a.scoreTotal),
    similarItems: similar,
    popularItems: popular,
    recentItems: recent,
    laneLimit: params.laneLimit,
    seriesOf: (item) => params.series?.[item.igdbGameId] ?? [],
  });
  const ids = (lane: RankedRecommendationItem[]): string[] => lane.map((item) => item.igdbGameId);
  return { blended: ids(lanes.blended), popular: ids(lanes.popular), recent: ids(lanes.recent) };
}

void test('similar games hold at most a fifth of every prefix of Blended', () => {
  // Production shape: similar outscores everything.
  const { blended } = build({
    similar: items('s', 143, 2),
    popular: items('p', 22, 0.5),
    recent: items('r', 68, 0.4),
    laneLimit: 50,
  });

  assert.equal(blended.length, 50);
  assert.equal(new Set(blended).size, 50);
  for (let length = 1; length <= blended.length; length += 1) {
    const similar = blended.slice(0, length).filter((id) => id.startsWith('s')).length;
    assert.ok(
      similar <= Math.ceil(length / 5),
      `${String(similar)} in the first ${String(length)}`
    );
  }
  assert.equal(blended.filter((id) => id.startsWith('s')).length, 10);
  assert.deepEqual(blended.slice(0, 7), ['s1', 'p1', 'p2', 'p3', 'p4', 's2', 'p5']);
});

void test('Blended merges by score and uses the share only as a ceiling', () => {
  const lane = build({ popular: items('p', 3, 2), similar: items('s', 1, 1), laneLimit: 4 });
  assert.deepEqual(lane.blended, ['p1', 'p2', 'p3', 's1']);
});

void test('similar games may exceed their share only when nothing else is left', () => {
  const lane = build({ similar: items('s', 4, 2), popular: items('p', 2, 0.5), laneLimit: 5 });
  assert.deepEqual(lane.blended, ['s1', 'p1', 'p2', 's2', 's3']);
});

void test('Popular and Recent come from their own games and borrow from each other first', () => {
  const lane = build({
    similar: items('s', 200, 2),
    popular: items('p', 3, 0.5),
    recent: items('r', 2, 0.9),
    other: items('x', 1, 3),
    laneLimit: 5,
  });

  assert.deepEqual(lane.popular, ['p1', 'p2', 'p3', 'r1', 'r2']);
  assert.deepEqual(lane.recent, ['r1', 'r2', 'p1', 'p2', 'p3']);
});

void test('thin feeds fall back to games without a source, then similar games', () => {
  const thin = { popular: items('p', 1, 1), other: items('x', 1, 0.1), similar: items('s', 2, 2) };
  assert.deepEqual(build({ ...thin, laneLimit: 4 }).popular, ['p1', 'x1', 's1', 's2']);
  assert.deepEqual(build({ ...thin, laneLimit: 4 }).recent, ['p1', 'x1', 's1', 's2']);
  assert.deepEqual(build({ similar: items('s', 2, 2), laneLimit: 2 }).recent, ['s1', 's2']);
});

void test('a series takes at most two places while anything else can be shown', () => {
  const popular = items('p', 5, 1);
  const series = { p1: ['a'], p2: ['b', 'a'], p3: ['b', 'a'] };
  const lane = build({ popular, laneLimit: 4, series });

  assert.deepEqual(lane.popular, ['p1', 'p2', 'p4', 'p5']);
  assert.deepEqual(lane.blended, ['p1', 'p2', 'p4', 'p5']);
  assert.deepEqual(build({ popular, laneLimit: 5, series }).popular, [
    'p1',
    'p2',
    'p4',
    'p5',
    'p3',
  ]);
});

void test('each game appears once per lane, whatever its platform or source', () => {
  const popular = items('p', 2, 1);
  const copies = popular.map((item) => ({ ...item, platformIgdbId: 48 }));
  const lane = build({ popular: [...copies, ...popular], recent: copies, laneLimit: 10 });
  assert.deepEqual(lane.popular, ['p1', 'p2']);
  assert.deepEqual([...lane.blended].sort(), ['p1', 'p2']);
});
